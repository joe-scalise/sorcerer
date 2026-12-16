import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '../../../shared/session'
import { getSessionResumeHealthBatch, type HandlerServices } from '../../ipc/shared-handlers'

const revparse = vi.hoisted(() => vi.fn())
vi.mock('simple-git', () => ({ simpleGit: () => ({ revparse }) }))
let home: string
let cwd: string
let services: HandlerServices
let sessions: Session[]
const temp = os.tmpdir()
const check = () => getSessionResumeHealthBatch(services, sessions.map(s => s.id), 'workspace')
function add(id: string, overrides: Partial<Session> = {}) {
  const s: Session = { id, name: id, project_id: 'project', provider: 'claude', worktree_path: cwd, status: 'idle', branch: 'topic', ...overrides }
  sessions.push(s)
  return s
}

beforeEach(async () => {
  home = await mkdtemp(path.join(temp, 'sorcerer-workspace-check-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.stubEnv('COPILOT_HOME', path.join(home, '.copilot'))
  cwd = path.join(home, 'project')
  await mkdir(cwd)
  sessions = []
  services = {
    db: { getSession: (id: string) => sessions.find(s => s.id === id), listSessions: () => sessions,
      getProject: () => ({ path: cwd }), updateSession: vi.fn() },
    pty: { scrollback: { getScrollback: () => '' }, spawn: vi.fn() }
  } as unknown as HandlerServices
  revparse.mockReset().mockResolvedValue('topic')
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (home && path.dirname(home) === temp && path.basename(home).startsWith('sorcerer-workspace-check-')) {
    await rm(home, { recursive: true, force: true })
  }
})

it('rejects unknown check modes before attempting directory recovery', async () => {
  add('s')
  await expect(getSessionResumeHealthBatch(services, ['s'], 'other')).rejects.toThrow('Invalid resume health batch')
  expect(revparse).not.toHaveBeenCalled()
})

it('verifies a pinned conversation and compares the checkout once per path, only on request', async () => {
  const dir = path.join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  await mkdir(dir, { recursive: true })
  for (const branch of ['topic', 'main', '']) {
    const id = randomUUID()
    await writeFile(path.join(dir, id + '.jsonl'), '{"type":"user"}\n')
    add(id, { claude_session_id: id, branch })
  }
  await getSessionResumeHealthBatch(services, sessions.map(s => s.id))
  expect(revparse).not.toHaveBeenCalled()
  const [ready, changed, noBranch] = await check()
  expect(ready).toMatchObject({ canResume: true, workspace: 'verified' })
  expect(changed).toMatchObject({ canResume: false, workspace: 'branch', currentBranch: 'topic' })
  expect(changed?.reason).toContain('main')
  expect(noBranch?.workspace).toBe('verified')
  expect(revparse).toHaveBeenCalledTimes(1)
  revparse.mockResolvedValue('HEAD')
  expect((await check())[0]).toMatchObject({ canResume: false, workspace: 'branch' })
  expect(revparse).toHaveBeenCalledTimes(2)
  expect(services.pty.spawn).not.toHaveBeenCalled()
})

it('does not count directory recovery as a pinned identity or write discovered Codex threads', async () => {
  const dir = path.join(home, '.codex')
  await mkdir(dir)
  const db = new DatabaseSync(path.join(dir, 'state.sqlite'))
  const id = randomUUID()
  try {
    db.exec('CREATE TABLE threads(id TEXT, cwd TEXT, archived INTEGER, source TEXT, created_at INTEGER, updated_at INTEGER)')
    db.prepare("INSERT INTO threads VALUES (?, ?, 0, 'cli', 100, 100)").run(id, cwd)
  } finally { db.close() }
  add('direct')
  add('pending', { provider: 'codex', resume_status: 'launching', started_at: 100 })
  add('exact', { provider: 'codex', provider_session_id: id })
  add('wrong', { provider: 'codex', provider_session_id: randomUUID() })
  const [direct, pending, exact, wrong] = await check()
  expect(direct?.workspace).toBe('conversation')
  expect(pending?.workspace).toBe('conversation')
  expect(exact?.workspace).toBe('verified')
  expect(wrong?.workspace).toBe('conversation')
  expect(services.db.updateSession).not.toHaveBeenCalled()
  expect(services.pty.spawn).not.toHaveBeenCalled()
})

it('distinguishes a missing checkout, deprecated/restart-only providers and mismatched Copilot conversations', async () => {
  const id = randomUUID()
  const dir = path.join(home, '.copilot', 'session-state', id)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'events.jsonl'), JSON.stringify({ type: 'session.start', data: { sessionId: id, context: { cwd } } }))
  add('moved', { worktree_path: path.join(home, 'missing') })
  add('gemini', { provider: 'gemini' })
  add('opencode', { provider: 'opencode' })
  add('exact', { provider: 'copilot', provider_session_id: id })
  add('wrong', { provider: 'copilot', provider_session_id: id, worktree_path: home })
  const [moved, gemini, opencode, exact, wrong] = await check()
  expect(moved?.workspace).toBe('directory')
  expect(gemini).toMatchObject({ canResume: false, level: 'warning', deprecated: true })
  expect(gemini?.restartOnly).toBeUndefined()
  expect(opencode?.restartOnly).toBe(true)
  expect(exact?.workspace).toBe('verified')
  expect(wrong?.workspace).toBe('conversation')
  expect(revparse).toHaveBeenCalledTimes(1)
})
