import { DatabaseSync } from 'node:sqlite'
import fs from 'fs'
import path from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const resolveModel = vi.hoisted(() => vi.fn((_db: unknown, _provider: string, model?: string): string | Promise<string> => model || ''))
const home = vi.hoisted(() => ({ path: '' }))
vi.mock('os', () => ({ default: { homedir: () => home.path, platform: () => process.platform } }))
vi.mock('electron', () => ({}))
vi.mock('../../services/provider-registry', () => ({
  resolveLaunchModel: resolveModel,
  getDefaultProviderId: () => 'antigravity'
}))

import {
  addAgent,
  agentHasConversation,
  collectProviderExcludeIds,
  createSession,
  getSessionDiagnostics,
  getSessionResumeHealth,
  getSessionResumeHealthBatch,
  importExternalSessions,
  reconcileProviderSessions,
  restartAgent,
  restartSession,
  resumeAgent,
  resumeSession,
  scanImportableSessions,
  startAgent
} from '../../ipc/shared-handlers'
import type { HandlerServices } from '../../ipc/shared-handlers'
import { AgentOrchestrator } from '../../services/agent-orchestrator'
import { findProviderRunner } from '../../services/provider-runners'
import { persistSessionExit } from '../../services/session-exit'

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'
const UUID_3 = '33333333-3333-4333-8333-333333333333'
const UUID_4 = '44444444-4444-4444-8444-444444444444'
const UUID_5 = '55555555-5555-4555-8555-555555555555'

interface SummaryRowInput {
  conversation_id: string
  title?: string | null
  preview?: string | null
  last_modified_time?: string | null
  workspace_uris?: string | null
  app_data_dir?: string | null
  parent_conversation_id?: string | null
}

let sessions: any[]
let agents: any[]
let db: any
let pty: any
let services: HandlerServices
let cwd: string
let dataDir: string

function writeSummaryDb(rows: SummaryRowInput[]): void {
  fs.mkdirSync(dataDir, { recursive: true })
  const dbPath = path.join(dataDir, 'conversation_summaries.db')
  try { fs.unlinkSync(dbPath) } catch { /* ignore */ }
  const sqlite = new DatabaseSync(dbPath)
  try {
    sqlite.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        last_modified_time TEXT,
        workspace_uris TEXT,
        app_data_dir TEXT,
        parent_conversation_id TEXT
      )
    `)
    const stmt = sqlite.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, last_modified_time, workspace_uris, app_data_dir, parent_conversation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const nowIso = new Date().toISOString()
    for (const row of rows) {
      stmt.run(
        row.conversation_id,
        row.title ?? 'Antigravity Session',
        row.preview ?? '',
        row.last_modified_time === undefined ? nowIso : row.last_modified_time,
        row.workspace_uris === undefined ? JSON.stringify([pathToFileURL(cwd).href]) : row.workspace_uris,
        row.app_data_dir === undefined ? 'antigravity-cli' : row.app_data_dir,
        row.parent_conversation_id ?? null
      )
    }
  } finally {
    sqlite.close()
  }
}

function writeBackingFile(id: string, ext: '.pb' | '.db' = '.pb', mtimeSec?: number): string {
  const convDir = path.join(dataDir, 'conversations')
  fs.mkdirSync(convDir, { recursive: true })
  const filePath = path.join(convDir, `${id}${ext}`)
  fs.writeFileSync(filePath, 'conversation-bytes')
  if (mtimeSec !== undefined) {
    const dt = new Date(mtimeSec * 1000)
    fs.utimesSync(filePath, dt, dt)
  }
  return filePath
}

function saveConversation(id: string, folder = cwd, overrides: Partial<SummaryRowInput> = {}, existingRows: SummaryRowInput[] = []): SummaryRowInput[] {
  const row: SummaryRowInput = {
    conversation_id: id,
    workspace_uris: JSON.stringify([pathToFileURL(folder).href]),
    ...overrides
  }
  const all = [...existingRows, row]
  writeSummaryDb(all)
  writeBackingFile(id)
  return all
}

beforeEach(() => {
  home.path = fs.mkdtempSync(path.join(process.env.TEMP || process.cwd(), 'sorcerer-agy-lifecycle-'))
  dataDir = path.join(home.path, '.gemini', 'antigravity-cli')
  cwd = path.join(home.path, 'project')
  fs.mkdirSync(cwd, { recursive: true })
  sessions = []
  agents = []
  db = {
    getSetting: () => 'true',
    getProject: (id: string) => (id === 'project' ? { id: 'project', name: 'Project', path: cwd } : undefined),
    listProjects: () => [{ id: 'project', name: 'Project', path: cwd }],
    listSessions: () => sessions,
    getSession: (id: string) => sessions.find((s) => s.id === id),
    addSession: (session: any) => {
      const row = { status: 'active', ...session }
      sessions.push(row)
      return row
    },
    updateSession: vi.fn((id: string, updates: any) => {
      const target = sessions.find((s) => s.id === id)
      if (!target) return undefined
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) target[k] = v
      }
      return target
    }),
    listAgents: () => agents,
    getAgent: (id: string) => agents.find((a) => a.id === id),
    addAgent: (agent: any) => {
      const row = { status: 'idle', created_at: Math.floor(Date.now() / 1000), ...agent }
      agents.push(row)
      return row
    },
    updateAgent: vi.fn((id: string, updates: any) => {
      const target = agents.find((a) => a.id === id)
      if (!target) return undefined
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) target[k] = v
      }
      return target
    }),
    getLatestAgentRun: vi.fn(() => undefined),
    saveAgentRun: vi.fn(),
    listAgentRuns: vi.fn(() => [])
  }
  pty = {
    spawn: vi.fn(),
    getPid: () => 321,
    isRunning: () => false,
    kill: vi.fn(),
    killSessionAndWait: vi.fn(),
    scrollback: { getScrollback: () => '' },
    onExit: vi.fn()
  }
  services = { db, pty, worktree: {}, fileWatcher: {} } as HandlerServices
  resolveModel.mockReset().mockImplementation((_db, _provider, model) => model || '')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home.path, { recursive: true, force: true })
})

describe('Antigravity CLI session lifecycle', () => {
  it('starts fresh sessions in launching without --continue/--conversation and captures on exit before resuming with --conversation', async () => {
    const session = await createSession(services, 'project', 'Agy Work', true, true, false, 'antigravity', 'gemini-4-neon-high')
    expect(session.provider).toBe('antigravity')
    expect(session.provider_session_id).toBeUndefined()
    expect(session.resume_status).toBe('launching')
    expect(session.resume_reason).toContain('Antigravity Conversation')

    const spawnArgs = pty.spawn.mock.calls[0][2].args as string[]
    expect(spawnArgs).toEqual(['--dangerously-skip-permissions', '--model', 'gemini-4-neon-high'])
    expect(spawnArgs).not.toContain('--continue')
    expect(spawnArgs).not.toContain('--conversation')

    // Before conversation exists on disk, health reports not resumable
    const launchingHealth = await getSessionResumeHealth(services, session.id)
    expect(launchingHealth.canResume).toBe(false)
    expect(launchingHealth.level).toBe('warning')

    // Antigravity CLI writes a single unambiguous conversation for cwd
    saveConversation(UUID_1)

    // Exit handler captures the conversation ID in a single snapshot
    const backend = findProviderRunner('antigravity')?.sessionBackend
    const saved = persistSessionExit(
      db,
      session,
      'finished output',
      0,
      backend,
      () => cwd,
      () => ({
        startedAt: session.started_at,
        excludeIds: collectProviderExcludeIds(db, 'antigravity', session.id)
      })
    )
    expect(saved).toMatchObject({
      status: 'idle',
      pid: null,
      provider_session_id: UUID_1,
      provider_session_source: 'cwd-capture',
      resume_status: 'ready',
      resume_reason: null
    })

    expect(getSessionDiagnostics(services, session.id)).toMatchObject({
      provider: 'antigravity',
      providerThreadId: UUID_1,
      providerThreadLabel: 'Antigravity Conversation',
      providerThreadSource: 'cwd-capture'
    })

    // Resume launches with exact --conversation <uuid>
    await resumeSession(services, session.id)
    const resumeArgs = pty.spawn.mock.calls.at(-1)![2].args as string[]
    expect(resumeArgs).toEqual(['--dangerously-skip-permissions', '--model', 'gemini-4-neon-high', '--conversation', UUID_1])
    expect(resumeArgs).not.toContain('--continue')
  })

  it('captures an unambiguous conversation on getSessionResumeHealth when still launching', async () => {
    const session = await createSession(services, 'project', 'Live Capture', true, false, false, 'antigravity')
    saveConversation(UUID_1)

    const health = await getSessionResumeHealth(services, session.id)
    expect(health).toEqual({ canResume: true, level: 'ok', reason: null, guidance: [] })
    expect(session.provider_session_id).toBe(UUID_1)
    expect(session.provider_session_source).toBe('cwd-capture')
    expect(session.resume_status).toBe('ready')

    await resumeSession(services, session.id)
    expect(pty.spawn.mock.calls.at(-1)![2].args).toContain('--conversation')
    expect(pty.spawn.mock.calls.at(-1)![2].args).toContain(UUID_1)
  })

  it('never guesses when 2 unclaimed conversations exist in the same folder, marks degraded, and blocks resume', async () => {
    const session = await createSession(services, 'project', 'Ambiguous', true, true, false, 'antigravity')
    const rows = saveConversation(UUID_1)
    saveConversation(UUID_2, cwd, {}, rows)

    const backend = findProviderRunner('antigravity')?.sessionBackend
    persistSessionExit(
      db,
      session,
      '',
      0,
      backend,
      () => cwd,
      () => ({
        startedAt: session.started_at,
        excludeIds: collectProviderExcludeIds(db, 'antigravity', session.id)
      })
    )

    expect(session.provider_session_id).toBeUndefined()
    expect(session.resume_status).toBe('degraded')
    expect(session.resume_reason).toContain('Antigravity Conversation')

    const health = await getSessionResumeHealth(services, session.id)
    expect(health.canResume).toBe(false)
    await expect(resumeSession(services, session.id)).rejects.toThrow(/Antigravity Conversation/)
    expect(pty.spawn).toHaveBeenCalledTimes(1)

    // Once another non-deleted session claims UUID_1, UUID_2 becomes unambiguous via excludeIds
    sessions.push({
      id: 'sibling-session',
      project_id: 'project',
      provider: 'antigravity',
      worktree_path: cwd,
      status: 'idle',
      provider_session_id: UUID_1
    })
    const disambiguatedHealth = await getSessionResumeHealth(services, session.id)
    expect(disambiguatedHealth.canResume).toBe(true)
    expect(session.provider_session_id).toBe(UUID_2)
  })

  it('keeps workspace batch checks read-only without mutating the database', async () => {
    const session = await createSession(services, 'project', 'Workspace Check', true, true, false, 'antigravity')
    session.status = 'idle'
    saveConversation(UUID_1)
    db.updateSession.mockClear()

    const [batchResult] = await getSessionResumeHealthBatch(services, [session.id], 'workspace')
    expect(batchResult).toMatchObject({ canResume: false, level: 'warning', workspace: 'conversation' })
    expect(session.provider_session_id).toBeUndefined()
    expect(db.updateSession).not.toHaveBeenCalled()

    // Once persisted, workspace batch check verifies it without mutating
    session.provider_session_id = UUID_1
    const [verifiedResult] = await getSessionResumeHealthBatch(services, [session.id], 'workspace')
    expect(verifiedResult).toMatchObject({ canResume: true, level: 'ok', workspace: 'verified' })
    expect(db.updateSession).not.toHaveBeenCalled()
  })

  it('clears the old provider_session_id on restart, does not re-capture it within 5s, and captures the new UUID once written', async () => {
    const session = await createSession(services, 'project', 'Restartable', true, true, false, 'antigravity')
    const rows = saveConversation(UUID_1)
    await getSessionResumeHealth(services, session.id)
    expect(session.provider_session_id).toBe(UUID_1)

    await restartSession(services, session.id)
    expect(session.provider_session_id).toBeNull()
    expect(session.provider_session_source).toBeNull()
    expect(session.resume_status).toBe('launching')
    const restartArgs = pty.spawn.mock.calls.at(-1)![2].args as string[]
    expect(restartArgs).not.toContain('--conversation')
    expect(restartArgs).not.toContain('--continue')

    // Immediately polling health within 5s (before agy writes UUID_2) must NOT re-capture UUID_1
    const immediateHealth = await getSessionResumeHealth(services, session.id)
    expect(immediateHealth.canResume).toBe(false)
    expect(session.provider_session_id).toBeNull()
    expect(session.resume_status).toBe('launching')

    // Resume must also refuse to re-capture UUID_1
    await expect(resumeSession(services, session.id)).rejects.toThrow(/Antigravity Conversation/)
    expect(session.provider_session_id).toBeNull()

    // Once agy writes UUID_2, health capture binds UUID_2 and clears the launch exclusion snapshot
    saveConversation(UUID_2, cwd, {}, rows)
    const capturedHealth = await getSessionResumeHealth(services, session.id)
    expect(capturedHealth).toEqual({ canResume: true, level: 'ok', reason: null, guidance: [] })
    expect(session.provider_session_id).toBe(UUID_2)
    expect(session.resume_status).toBe('ready')
    expect(collectProviderExcludeIds(db, 'antigravity', session.id).has(UUID_1)).toBe(false)
  })

  it('ignores pre-existing recent untracked conversations in the same cwd on fresh create and captures the newly created UUID', async () => {
    // An untracked CLI conversation already exists in cwd from <5s ago
    const existingRows = saveConversation(UUID_1)

    const session = await createSession(services, 'project', 'Fresh In Shared Cwd', true, true, false, 'antigravity')
    expect(session.provider_session_id).toBeUndefined()
    expect(session.resume_status).toBe('launching')

    // Before the newly spawned agy writes its own conversation, UUID_1 must NOT be captured
    const beforeWriteHealth = await getSessionResumeHealth(services, session.id)
    expect(beforeWriteHealth.canResume).toBe(false)
    expect(session.provider_session_id).toBeUndefined()

    // Exit capture before UUID_2 is written must also ignore UUID_1
    const backend = findProviderRunner('antigravity')?.sessionBackend
    persistSessionExit(
      db,
      session,
      '',
      0,
      backend,
      () => cwd,
      () => ({
        startedAt: session.started_at,
        excludeIds: collectProviderExcludeIds(db, 'antigravity', session.id)
      })
    )
    expect(session.provider_session_id).toBeUndefined()
    expect(session.resume_status).toBe('degraded')

    // Once the new conversation UUID_2 is written, capture binds UUID_2 unambiguously
    saveConversation(UUID_2, cwd, {}, existingRows)
    const afterWriteHealth = await getSessionResumeHealth(services, session.id)
    expect(afterWriteHealth).toEqual({ canResume: true, level: 'ok', reason: null, guidance: [] })
    expect(session.provider_session_id).toBe(UUID_2)
    expect(session.resume_status).toBe('ready')
  })

  it('reconciles launching Antigravity sessions on startup', async () => {
    const captured = await createSession(services, 'project', 'Reconcile Capture', true, true, false, 'antigravity')
    const missing = await createSession(services, 'project', 'Reconcile Missing', true, true, false, 'antigravity')
    missing.worktree_path = path.join(home.path, 'other-folder')
    fs.mkdirSync(missing.worktree_path, { recursive: true })
    saveConversation(UUID_1)

    const result = await reconcileProviderSessions(db)
    expect(result).toEqual({ checked: 2, updated: 2 })
    expect(captured.provider_session_id).toBe(UUID_1)
    expect(captured.resume_status).toBe('ready')
    expect(missing.provider_session_id).toBeUndefined()
    expect(missing.resume_status).toBe('degraded')
  })

  it('discovers and imports Antigravity CLI conversations while excluding Desktop App, subagent, and symlinked rows', async () => {
    const externalFile = path.join(home.path, 'outside.pb')
    fs.writeFileSync(externalFile, 'outside')

    writeSummaryDb([
      { conversation_id: UUID_1, title: 'Valid CLI Chat', app_data_dir: 'antigravity-cli', parent_conversation_id: null },
      { conversation_id: UUID_2, title: 'Desktop Chat', app_data_dir: 'antigravity', parent_conversation_id: null },
      { conversation_id: UUID_3, title: 'Subagent Chat', app_data_dir: 'antigravity-cli', parent_conversation_id: UUID_1 },
      { conversation_id: UUID_4, title: 'Symlinked Backing', app_data_dir: 'antigravity-cli', parent_conversation_id: null }
    ])
    writeBackingFile(UUID_1, '.pb')
    writeBackingFile(UUID_2, '.pb')
    writeBackingFile(UUID_3, '.pb')

    // Attempt symlink backing file for UUID_4 (fall back gracefully if unprivileged Windows forbids file symlinks)
    let createdFileSymlink = false
    try {
      fs.symlinkSync(externalFile, path.join(dataDir, 'conversations', `${UUID_4}.pb`), 'file')
      createdFileSymlink = true
    } catch {
      // No backing file created for UUID_4 when file symlink creation is restricted
    }

    const candidates = await scanImportableSessions(services)
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      id: `antigravity:${UUID_1}`,
      provider: 'antigravity',
      providerSessionId: UUID_1,
      title: 'Valid CLI Chat',
      projectId: 'project'
    })
    if (createdFileSymlink) {
      expect(candidates.some((c) => c.providerSessionId === UUID_4)).toBe(false)
    }

    const [imported] = await importExternalSessions(services, [`antigravity:${UUID_1}`])
    expect(imported).toMatchObject({
      provider: 'antigravity',
      provider_session_id: UUID_1,
      provider_session_source: 'import-validated',
      resume_status: 'ready'
    })
    expect(await scanImportableSessions(services)).toEqual([])

    await resumeSession(services, imported.id)
    expect(pty.spawn.mock.calls.at(-1)![2].args).toContain('--conversation')
    expect(pty.spawn.mock.calls.at(-1)![2].args).toContain(UUID_1)

    // Also verify symlinked conversations directory is rejected during discovery
    const convDir = path.join(dataDir, 'conversations')
    fs.rmSync(convDir, { recursive: true, force: true })
    const externalDir = path.join(home.path, 'outside-conversations')
    fs.mkdirSync(externalDir, { recursive: true })
    fs.writeFileSync(path.join(externalDir, `${UUID_5}.pb`), 'outside')
    writeSummaryDb([{ conversation_id: UUID_5, title: 'Symlinked Dir Chat', app_data_dir: 'antigravity-cli' }])
    fs.symlinkSync(externalDir, convDir, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await scanImportableSessions(services)).toEqual([])
  })
})

describe('Antigravity CLI standalone agent lifecycle', () => {
  it('starts fresh, checks conversation presence, captures on exit/resume, resumes with --conversation, and clears ID on restart', async () => {
    const agent = await addAgent(services, {
      id: 'agy-agent',
      name: 'Antigravity Agent',
      provider: 'antigravity',
      mission: 'Audit tests',
      bypass_permissions: true
    })
    const agentDir = path.join(home.path, '.sorcerer', 'agents', agent.id)

    expect(agentHasConversation(services, agent.id)).toBe(false)

    await startAgent(services, agent.id)
    expect(agent.provider_session_id).toBeNull()
    expect(pty.spawn.mock.calls[0][2].args).toEqual(['--dangerously-skip-permissions', '-p', 'Audit tests'])

    // Antigravity writes a conversation for agentDir
    saveConversation(UUID_1, agentDir)
    expect(agentHasConversation(services, agent.id)).toBe(true)

    // Resume captures and persists provider_session_id, then passes --conversation <uuid>
    await resumeAgent(services, agent.id)
    expect(agent.provider_session_id).toBe(UUID_1)
    expect(pty.spawn.mock.calls.at(-1)![2].args).toEqual([
      '--dangerously-skip-permissions',
      '-p',
      'Audit tests',
      '--conversation',
      UUID_1
    ])

    // Restart clears old provider_session_id and starts fresh without re-capturing UUID_1
    await restartAgent(services, agent.id)
    expect(agent.provider_session_id).toBeNull()
    expect(pty.spawn.mock.calls.at(-1)![2].args).toEqual(['--dangerously-skip-permissions', '-p', 'Audit tests'])
    expect(agentHasConversation(services, agent.id)).toBe(false)
    await expect(resumeAgent(services, agent.id)).rejects.toThrow(/missing or belongs to another folder/)

    // Once restarted agent writes UUID_2, resume captures UUID_2 and clears launch exclusions
    saveConversation(UUID_2, agentDir, {}, [{ conversation_id: UUID_1, workspace_uris: JSON.stringify([pathToFileURL(agentDir).href]) }])
    expect(agentHasConversation(services, agent.id)).toBe(true)
    await resumeAgent(services, agent.id)
    expect(agent.provider_session_id).toBe(UUID_2)
    expect(pty.spawn.mock.calls.at(-1)![2].args).toEqual([
      '--dangerously-skip-permissions',
      '-p',
      'Audit tests',
      '--conversation',
      UUID_2
    ])
  })

  it('runs scheduled missions fresh first, captures on exit, resumes with --conversation, and refuses ambiguous history', async () => {
    vi.useFakeTimers()
    const agent = await addAgent(services, {
      id: 'sched-agy',
      name: 'Scheduled Antigravity',
      provider: 'antigravity',
      mission: 'Check repo health',
      bypass_permissions: true,
      schedule_minutes: 5
    })
    const agentDir = path.join(home.path, '.sorcerer', 'agents', agent.id)
    const orchestrator = new AgentOrchestrator(db, pty, null)

    try {
      orchestrator.start()
      // Run 1: fresh (no history, no provider_session_id)
      await orchestrator.runNow(agent.id)
      expect(pty.spawn.mock.calls[0][2].args).toEqual(['--dangerously-skip-permissions', '-p', 'Check repo health'])
      expect(agent.provider_session_id).toBeNull()

      // Antigravity writes its conversation and exits -> orchestrator captures UUID_1
      saveConversation(UUID_1, agentDir)
      pty.onExit.mock.calls[0][0](agent.id, 0)
      expect(agent.provider_session_id).toBe(UUID_1)

      // Run 2: hasHistory + provider_session_id -> resumes with --conversation <UUID_1> and -p <mission>
      db.getLatestAgentRun.mockReturnValue({ id: 'run-1' })
      await orchestrator.runNow(agent.id)
      expect(pty.spawn.mock.calls[1][2].args).toEqual([
        '--dangerously-skip-permissions',
        '-p',
        'Check repo health',
        '--conversation',
        UUID_1
      ])
      pty.onExit.mock.calls[0][0](agent.id, 0)

      // If history exists but provider_session_id is missing and 2 conversations exist -> throws clearly instead of guessing
      agent.provider_session_id = null
      const rows = saveConversation(UUID_1, agentDir)
      saveConversation(UUID_2, agentDir, {}, rows)
      await expect(orchestrator.runNow(agent.id)).rejects.toThrow(/missing or belongs to another folder/)
      expect(pty.spawn).toHaveBeenCalledTimes(2)
    } finally {
      orchestrator.stop()
      vi.useRealTimers()
    }
  })

  it('anchors scheduled mission Run 2 retry capture to latestRun.started_at when agent.last_run_at is later than conversation mtime', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    const agent = await addAgent(services, {
      id: 'sched-agy-delayed-flush',
      name: 'Delayed Flush Agent',
      provider: 'antigravity',
      mission: 'Scan nightly',
      bypass_permissions: true,
      schedule_minutes: 5
    })
    const agentDir = path.join(home.path, '.sorcerer', 'agents', agent.id)
    const orchestrator = new AgentOrchestrator(db, pty, null)

    try {
      orchestrator.start()
      // Run 1 starts at 12:00:00
      await orchestrator.runNow(agent.id)
      const run1StartedAt = Math.floor(Date.now() / 1000)

      // Run 1 finishes 60s later at 12:01:00 before agy flushes its summary DB
      vi.advanceTimersByTime(60_000)
      pty.onExit.mock.calls[0][0](agent.id, 0)
      const run1CompletedAt = Math.floor(Date.now() / 1000)
      expect(agent.provider_session_id).toBeNull()
      expect(agent.last_run_at).toBe(run1CompletedAt)

      // Conversation from Run 1 was last modified at 12:00:20 (40s before completedAt, >5s gap)
      const convTimeIso = new Date((run1StartedAt + 20) * 1000).toISOString()
      saveConversation(UUID_1, agentDir, { last_modified_time: convTimeIso })
      db.getLatestAgentRun.mockReturnValue({
        id: 'run-1',
        started_at: run1StartedAt,
        completed_at: run1CompletedAt
      })

      // Run 2 starts at 12:06:00 and retries capture anchored to latestRun.started_at (12:00:00)
      vi.advanceTimersByTime(300_000)
      await orchestrator.runNow(agent.id)
      expect(agent.provider_session_id).toBe(UUID_1)
      expect(pty.spawn.mock.calls[1][2].args).toEqual([
        '--dangerously-skip-permissions',
        '-p',
        'Scan nightly',
        '--conversation',
        UUID_1
      ])
    } finally {
      orchestrator.stop()
      vi.useRealTimers()
    }
  })
})

describe('Gemini CLI deprecation enforcement', () => {
  it('blocks creating, resuming, restarting, and scheduling legacy gemini sessions/agents and never spawns Claude', async () => {
    const legacySession = {
      id: 'legacy-gemini-session',
      project_id: 'project',
      name: 'Old Gemini',
      provider: 'gemini',
      worktree_path: cwd,
      status: 'idle',
      branch: 'main'
    }
    sessions.push(legacySession)

    const health = await getSessionResumeHealth(services, legacySession.id)
    expect(health).toMatchObject({
      canResume: false,
      level: 'warning',
      deprecated: true
    })
    expect(health.reason).toContain('Gemini CLI has been deprecated')

    expect(getSessionDiagnostics(services, legacySession.id)).toMatchObject({
      provider: 'gemini',
      providerThreadLabel: 'Gemini CLI (Deprecated)'
    })

    await expect(createSession(services, 'project', 'New Gemini', true, true, false, 'gemini')).rejects.toThrow(
      /Gemini CLI has been deprecated/
    )
    await expect(resumeSession(services, legacySession.id)).rejects.toThrow(/Gemini CLI has been deprecated/)
    await expect(restartSession(services, legacySession.id)).rejects.toThrow(/Gemini CLI has been deprecated/)

    await expect(addAgent(services, { name: 'New Gemini Agent', provider: 'gemini' })).rejects.toThrow(
      /Gemini CLI has been deprecated/
    )

    const legacyAgent = {
      id: 'legacy-gemini-agent',
      name: 'Old Gemini Agent',
      provider: 'gemini',
      mission: 'Legacy mission',
      bypass_permissions: 1,
      schedule_minutes: 5,
      status: 'idle'
    }
    agents.push(legacyAgent)
    const legacyAgentDir = path.join(home.path, '.sorcerer', 'agents', legacyAgent.id)
    fs.mkdirSync(legacyAgentDir, { recursive: true })
    expect(agentHasConversation(services, legacyAgent.id)).toBe(false)

    await expect(startAgent(services, legacyAgent.id)).rejects.toThrow(/Gemini CLI has been deprecated/)
    await expect(resumeAgent(services, legacyAgent.id)).rejects.toThrow(/Gemini CLI has been deprecated/)
    await expect(restartAgent(services, legacyAgent.id)).rejects.toThrow(/Gemini CLI has been deprecated/)

    vi.useFakeTimers()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const orchestrator = new AgentOrchestrator(db, pty, null)
    try {
      orchestrator.start()
      // Scheduled check ticks must skip deprecated gemini agents silently without updating last_run_at
      db.updateAgent.mockClear()
      await vi.advanceTimersByTimeAsync(35_000)
      expect(db.updateAgent).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()

      // Explicit manual runNow still rejects with deprecation error
      await expect(orchestrator.runNow(legacyAgent.id)).rejects.toThrow(/Gemini CLI has been deprecated/)
    } finally {
      orchestrator.stop()
      errorSpy.mockRestore()
      vi.useRealTimers()
    }

    // Critical invariant: Claude (or any other CLI) was NEVER spawned!
    expect(pty.spawn).not.toHaveBeenCalled()
  })
})
