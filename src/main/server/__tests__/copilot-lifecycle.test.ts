import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const resolveModel = vi.hoisted(() => vi.fn((_db: unknown, _provider: string, model?: string): string | Promise<string> => model || ''))
const home = vi.hoisted(() => ({ path: '' }))
vi.mock('os', () => ({ default: { homedir: () => home.path, platform: () => process.platform } }))
vi.mock('electron', () => ({}))
vi.mock('child_process', () => ({ execFile: (_command: string, _args: string[], _options: unknown, cb: Function) => { cb(null, 'Usage: copilot --session-id <id> --model <model>', ''); return { stdin: null } } }))
vi.mock('../../services/provider-registry', () => ({
  resolveLaunchModel: resolveModel,
  getDefaultProviderId: () => 'copilot'
}))
import { createSession, restartSession, resumeSession, getSessionResumeHealth, scanImportableSessions, importExternalSessions, getSessionDiagnostics, startAgent, resumeAgent, restartAgent } from '../../ipc/shared-handlers'
import type { HandlerServices } from '../../ipc/shared-handlers'
import { checkResumeFailed } from '../../ipc/shared-handlers'
import { AgentOrchestrator } from '../../services/agent-orchestrator'

let sessions: any[]
let agent: any
let db: any
let pty: any
let services: HandlerServices
let cwd: string
beforeEach(() => {
  home.path = fs.mkdtempSync(path.join(process.env.TEMP || process.cwd(), 'sorcerer-copilot-lifecycle-'))
  vi.stubEnv('COPILOT_HOME', path.join(home.path, '.copilot'))
  cwd = path.join(home.path, 'project')
  fs.mkdirSync(cwd)
  sessions = []
  agent = { id: 'agent-one', provider: 'copilot', mission: 'Check status', bypass_permissions: 1 }
  db = {
    getSetting: () => 'true',
    getProject: () => ({ id: 'project', name: 'Project', path: cwd }),
    listProjects: () => [{ id: 'project', name: 'Project', path: cwd }],
    listSessions: () => sessions,
    getSession: (id: string) => sessions.find(session => session.id === id),
    addSession: (session: any) => { sessions.push(session); return session },
    updateSession: (id: string, updates: any) => Object.assign(db.getSession(id), updates),
    getAgent: () => agent,
    updateAgent: (_id: string, updates: any) => Object.assign(agent, updates)
  }
  pty = { spawn: vi.fn(), getPid: () => 123, isRunning: () => false, kill: vi.fn(), killSessionAndWait: vi.fn(), scrollback: { getScrollback: () => '' } }
  services = { db, pty, worktree: {}, fileWatcher: {} } as HandlerServices
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home.path, { recursive: true, force: true })
})
function save(id: string, folder = cwd) {
  const root = path.join(home.path, '.copilot/session-state', id)
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'events.jsonl'), JSON.stringify({ type: 'session.start', data: { sessionId: id, context: { cwd: folder } } }))
  fs.writeFileSync(path.join(root, 'workspace.yaml'), 'summary: Imported conversation\n')
}

it('consumes resume tracking on a requested stop and still reports unexpected early exits', async () => {
  const session = { id: 'stopped', project_id: 'project', provider: 'claude', worktree_path: cwd, status: 'idle' }
  sessions.push(session)
  await resumeSession(services, session.id)
  expect(checkResumeFailed(session.id, 'No conversation found', true)).toBeNull()
  expect(checkResumeFailed(session.id, '', false)).toBeNull()
  await resumeSession(services, session.id)
  expect(checkResumeFailed(session.id, '', false)).toBe('Session exited immediately after resume')
})

it('creates pinned sessions, blocks missing history, resumes exact identity, and gives restarts a new conversation', async () => {
  const session = await createSession(services, 'project', 'Work', true, false, false, 'copilot')
  const id = session.provider_session_id
  expect(id).toBeTruthy()
  expect(pty.spawn.mock.calls[0][2].args).toContain(`--session-id=${id}`)
  expect(pty.spawn.mock.calls[0][2].args).not.toContain('--allow-all')
  expect((await getSessionResumeHealth(services, session.id)).canResume).toBe(false)
  await expect(resumeSession(services, session.id)).rejects.toThrow('missing')
  expect(pty.spawn).toHaveBeenCalledOnce()
  save(id)
  expect((await getSessionResumeHealth(services, session.id)).canResume).toBe(true)
  await resumeSession(services, session.id)
  expect(pty.spawn.mock.calls.at(-1)[2].args).toContain(`--resume=${id}`)
  expect(getSessionDiagnostics(services, session.id)).toMatchObject({ providerThreadId: id, providerThreadLabel: 'Copilot Session' })
  await restartSession(services, session.id)
  expect(session.provider_session_id).not.toBe(id)
  expect(pty.spawn.mock.calls.at(-1)[2].args).toContain(`--session-id=${session.provider_session_id}`)
})

it('imports external conversations with validated identities and does not offer them twice', async () => {
  const id = 'd1e093fd-23a3-414b-b9e8-200642414e10'
  save(id)
  const candidates = await scanImportableSessions(services)
  expect(candidates).toHaveLength(1)
  expect(candidates[0]).toMatchObject({ id: `copilot:${id}`, title: 'Imported conversation', projectId: 'project' })
  const [imported] = await importExternalSessions(services, [`copilot:${id}`])
  expect(imported).toMatchObject({ provider: 'copilot', provider_session_id: id, resume_status: 'ready', provider_session_source: 'import-validated' })
  expect(await scanImportableSessions(services)).toEqual([])
  await resumeSession(services, imported.id)
  expect(pty.spawn.mock.calls.at(-1)[2].args).toContain(`--resume=${id}`)
})

it('isolates experimental Agent histories and resumes missions with their own conversation', async () => {
  await startAgent(services, agent.id)
  const id = agent.provider_session_id
  expect(pty.spawn.mock.calls.at(-1)[2].args).toEqual(expect.arrayContaining(['-p', 'Check status', '--allow-all', `--session-id=${id}`]))
  await expect(resumeAgent(services, agent.id)).rejects.toThrow('missing')
  save(id, path.join(home.path, '.sorcerer/agents', agent.id))
  await resumeAgent(services, agent.id)
  expect(pty.spawn.mock.calls.at(-1)[2].args).toContain(`--resume=${id}`)
  await restartAgent(services, agent.id)
  expect(agent.provider_session_id).not.toBe(id)
})

it('resumes each scheduled mission with its pinned conversation rather than global history', async () => {
  vi.useFakeTimers()
  db.listAgents = () => [agent]
  db.getLatestAgentRun = () => ({})
  db.saveAgentRun = vi.fn()
  db.listAgentRuns = () => []
  pty.onExit = vi.fn()
  const orchestrator = new AgentOrchestrator(db, pty, null)
  try {
    orchestrator.start()
    await orchestrator.runNow(agent.id)
    const id = agent.provider_session_id
    save(id, path.join(home.path, '.sorcerer/agents', agent.id))
    pty.onExit.mock.calls[0][0](agent.id, 0)
    await orchestrator.runNow(agent.id)
    expect(pty.spawn.mock.calls.at(-1)[2].args).toEqual(expect.arrayContaining(['-p', 'Check status', `--resume=${id}`]))
    expect(pty.spawn.mock.calls.at(-1)[2].args).not.toContain('--continue')
  } finally {
    orchestrator.stop()
    vi.useRealTimers()
  }
})

it('does not launch an agent removed or already running while discovering its model', async () => {
  for (const change of ['removed', 'running', 'shutdown']) {
    let finish!: (model: string) => void
    const discovering = new Promise<void>(started => {
      resolveModel.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started() }))
    })
    db.getAgent = () => agent
    pty.isRunning = () => false
    const start = startAgent(services, agent.id)
    await discovering
    if (change === 'removed') db.getAgent = () => undefined
    if (change === 'running') pty.isRunning = () => true
    if (change === 'shutdown') pty.launchesBlocked = true
    finish('')
    await expect(start).rejects.toThrow()
  }
  expect(pty.spawn).not.toHaveBeenCalled()
  expect(agent.provider_session_id).toBeUndefined()
})

it('accepts only one launch while an agent restart is preparing', async () => {
  let finish!: (model: string) => void
  resolveModel.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const first = startAgent(services, agent.id)
  await expect(restartAgent(services, agent.id)).rejects.toThrow('already starting')
  finish('')
  await first
  expect(pty.spawn).toHaveBeenCalledOnce()
})

it('keeps the previous conversation when a replacement terminal cannot spawn', async () => {
  const session = await createSession(services, 'project', 'Work', true, false, false, 'copilot')
  const previousId = session.provider_session_id
  pty.spawn.mockImplementationOnce(() => { throw new Error('PTY unavailable') })
  await expect(restartSession(services, session.id)).rejects.toThrow('PTY unavailable')
  expect(session.provider_session_id).toBe(previousId)
  save(previousId)
  await resumeSession(services, session.id)
  expect(pty.spawn.mock.calls.at(-1)[2].args).toContain(`--resume=${previousId}`)
})

it('returns the connected PID and keeps a pinned conversation after an asynchronous launch failure', async () => {
  let pid: number | undefined
  pty.getPid = () => pid
  pty.spawn.mockImplementationOnce(async () => {
    await Promise.resolve()
    pid = 543
  })
  const session = await createSession(services, 'project', 'Work', true, false, false, 'copilot')
  expect(session.pid).toBe(543)
  expect(db.getSession(session.id).pid).toBe(543)
  const prior = session.provider_session_id
  pty.spawn.mockRejectedValueOnce(new Error('The terminal failed to start (exit 2).'))
  await expect(restartSession(services, session.id)).rejects.toThrow('failed to start')
  expect(db.getSession(session.id).provider_session_id).toBe(prior)
})

it('stops a new terminal when its running state cannot be saved', async () => {
  const session = await createSession(services, 'project', 'Work', true, false, false, 'copilot')
  db.updateSession = () => { throw new Error('Disk full') }
  pty.killSessionAndWait.mockClear()
  await expect(restartSession(services, session.id)).rejects.toThrow('Disk full')
  expect(pty.killSessionAndWait.mock.calls).toEqual([[session.id], [session.id]])
  expect(pty.spawn).toHaveBeenCalledTimes(2)
})
