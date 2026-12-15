import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockedHome = vi.hoisted(() => ({ path: '' }))
vi.mock('os', () => ({ default: { homedir: () => mockedHome.path } }))
import { DatabaseService } from '../database-service'
import { persistSessionExit } from '../session-exit'

describe('atomic database persistence', () => {
  let db: DatabaseService
  let databasePath: string
  let original: Buffer
  const tempRoot = path.resolve(process.env.TEMP || process.env.TMP || process.cwd())

  beforeEach(async () => {
    mockedHome.path = fs.mkdtempSync(path.join(tempRoot, 'sorcerer-persistence-'))
    databasePath = path.join(mockedHome.path, '.sorcerer', 'sorcerer.db')
    db = new DatabaseService()
    await db.ensureReady()
    db.setSetting('persistence-test', 'saved')
    original = fs.readFileSync(databasePath)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
    if (path.resolve(mockedHome.path).startsWith(`${tempRoot}${path.sep}`)) {
      fs.rmSync(mockedHome.path, { recursive: true, force: true })
    }
  })

  async function expectOriginalReadable(): Promise<void> {
    expect(fs.readFileSync(databasePath)).toEqual(original)
    expect(fs.readdirSync(path.dirname(databasePath))).toEqual(['sorcerer.db'])
    vi.restoreAllMocks()
    // Reopen before closing the modified in-memory instance: close itself saves.
    const reopened = new DatabaseService()
    await reopened.ensureReady()
    expect(reopened.getSetting('persistence-test')).toBe('saved')
    reopened.close()
  }

  it.each([true, false])('saves exit status, summary and validation in one flushed snapshot (valid=%s)', async valid => {
    db.addProject('p', 'Project', '/repo')
    db.addSession({ id: 's', project_id: 'p', name: 'Session', branch: 'main', worktree_path: '/repo' })
    const session = db.updateSession('s', { pid: 42, provider_session_id: 'thread' })
    const validate = vi.fn(() => valid)
    const writes = vi.spyOn(fs, 'renameSync')
    const flush = vi.spyOn(fs, 'fsyncSync')
    const saved = persistSessionExit(db, session, '\x1b[32mcomplete\x1b[0m\r\n', 0, { label: 'Thread', validate }, () => '/repo')
    expect(validate).toHaveBeenCalledWith('thread', '/repo')
    expect(flush).toHaveBeenCalledOnce()
    expect(writes).toHaveBeenCalledOnce()
    const reopened = new DatabaseService()
    await reopened.ensureReady()
    expect(saved).toEqual(reopened.getSession('s'))
    expect(reopened.getSession('s')).toMatchObject({
      status: 'idle', pid: null, last_output_tail: 'complete', last_exit_code: 0, last_exited_at: expect.any(Number),
      resume_status: valid ? 'ready' : 'degraded',
      resume_reason: valid ? null : expect.stringContaining('Thread'),
      provider_session_validated_at: valid ? expect.any(Number) : null
    })
    reopened.close()
  })

  it('persists the exit before surfacing a backend validation error', () => {
    db.addProject('p', 'Project', '/repo')
    const session = db.addSession({ id: 's', project_id: 'p', name: 'Session', branch: 'main', worktree_path: '/repo' })
    const writes = vi.spyOn(fs, 'renameSync')
    expect(() => persistSessionExit(db, session, 'error', 17, {
      label: 'Thread', validate: () => { throw new Error('validation failed') }
    }, () => '/repo')).toThrow('validation failed')
    expect(writes).toHaveBeenCalledOnce()
    expect(db.getSession('s')).toMatchObject({ status: 'idle', pid: null, last_exit_code: 17, last_output_tail: 'error' })
  })

  it.each(['archived', 'deleted'])('keeps a %s terminal closed and saves its shorter output tail', status => {
    db.addProject('p', 'Project', '/repo')
    const session = db.addSession({ id: 's', project_id: 'p', name: 'Shell', branch: 'main', worktree_path: '/repo', type: 'quick-terminal', status })
    const cwd = vi.fn(() => '/repo')
    persistSessionExit(db, session, 'a'.repeat(1500), 1, { label: 'Thread', validate: () => true }, cwd)
    expect(cwd).not.toHaveBeenCalled()
    expect(db.getSession('s')).toMatchObject({ status, last_exit_code: 1, last_output_tail: 'a'.repeat(1200) })
  })

  it('recovers stale PTYs in one snapshot and skips writes on a clean startup', async () => {
    db.addProject('p', 'Project', '/repo')
    const session = { project_id: 'p', name: 'Session', branch: 'main', worktree_path: '/repo' }
    db.addSession({ ...session, id: 'terminal', type: 'quick-terminal' })
    db.addSession({ ...session, id: 'child', parent_session_id: 'terminal', team_name: 'mock-team' })
    db.addSession({ ...session, id: 'archived', status: 'archived' })
    db.updateSession('child', { pid: 123 })
    db.addAgent({ id: 'agent', name: 'Agent' })
    db.updateAgent('agent', { status: 'active', pid: 456 })
    db.close()
    const writes = vi.spyOn(fs, 'renameSync')
    db = new DatabaseService({ recoverOnStartup: true })
    await db.ensureReady()
    expect(writes).toHaveBeenCalledTimes(1)
    expect(db.getAgent('agent')).toMatchObject({ status: 'idle', pid: null })
    expect(db.getSession('terminal')).toBeUndefined()
    expect(db.getSession('child')).toMatchObject({ status: 'idle', pid: null, parent_session_id: null, team_name: null })
    expect(db.getSession('archived')?.status).toBe('archived')
    db.close()
    writes.mockClear()
    db = new DatabaseService({ recoverOnStartup: true })
    await db.ensureReady()
    expect(writes).not.toHaveBeenCalled()
    expect(db.getSession('child')?.status).toBe('idle')
  })

  it('discards failed recovery without overwriting the saved database on close', async () => {
    db.addProject('p', 'Project', '/repo')
    db.addSession({ id: 'qt', project_id: 'p', name: 'Terminal', branch: 'main', worktree_path: '/repo', type: 'quick-terminal' })
    db.close()
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('sharing violation') })
    db = new DatabaseService({ recoverOnStartup: true })
    await expect(db.ensureReady()).rejects.toThrow('sharing violation')
    db.close()
    db = new DatabaseService()
    await db.ensureReady()
    expect(db.getSession('qt')?.status).toBe('active')
  })

  it('flushes and closes a same-directory snapshot before replacing, then reloads it', async () => {
    const write = vi.spyOn(fs, 'writeFileSync')
    const flush = vi.spyOn(fs, 'fsyncSync')
    const close = vi.spyOn(fs, 'closeSync')
    const rename = vi.spyOn(fs, 'renameSync')
    db.setSetting('persistence-test', 'updated')
    expect(write.mock.calls[0][0]).toEqual(expect.any(Number))
    expect(flush).toHaveBeenCalledWith(write.mock.calls[0][0])
    expect(close).toHaveBeenCalledWith(write.mock.calls[0][0])
    expect(rename).toHaveBeenCalledWith(expect.stringMatching(/sorcerer\.db\.[\w-]+\.tmp$/), databasePath)
    expect(path.dirname(String(rename.mock.calls[0][0]))).toBe(path.dirname(databasePath))
    expect(flush.mock.invocationCallOrder[0]).toBeGreaterThan(write.mock.invocationCallOrder[0])
    expect(close.mock.invocationCallOrder[0]).toBeGreaterThan(flush.mock.invocationCallOrder[0])
    expect(rename.mock.invocationCallOrder[0]).toBeGreaterThan(close.mock.invocationCallOrder[0])
    expect(fs.readdirSync(path.dirname(databasePath))).toEqual(['sorcerer.db'])
    vi.restoreAllMocks()
    db.close()
    db = new DatabaseService()
    await db.ensureReady()
    expect(db.getSetting('persistence-test')).toBe('updated')
  })

  it('keeps foreign keys enabled after snapshots so project deletion cascades', () => {
    db.addProject('p', 'Project', '/test-project')
    db.addSession({ id: 's', project_id: 'p', name: 'Session', branch: 'branch', worktree_path: '/test-worktree' })
    db.setSetting('another-save', 'value')
    db.removeProject('p')
    expect(db.getSession('s')).toBeUndefined()
  })

  it('restores an in-memory session when saving its deletion fails', () => {
    db.addProject('p', 'Project', '/test-project')
    db.addSession({ id: 's', project_id: 'p', name: 'Session', branch: 'branch', worktree_path: '/test-worktree' })
    db.saveQuickNote('note', 's', 'session', 'must survive')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('disk failure') })
    expect(() => db.removeSession('s', '/test-worktree')).toThrow('disk failure')
    expect(db.getQuickNote('s', 'session')?.content).toBe('must survive')
    expect(db.isDetachedWorktree('/test-worktree')).toBe(false)
    expect(db.getSession('s')).toBeDefined()
    vi.restoreAllMocks()
    db.setSetting('later-save', 'value')
    expect(db.getSession('s')).toBeDefined()
  })

  it('remembers detached checkouts through restarts and imports until a new checkout takes the path', async () => {
    const worktree = path.join(mockedHome.path, '.sorcerer', 'workspaces', 'repo', 'Mixed Case')
    const variant = process.platform === 'win32' ? worktree.toUpperCase().replaceAll('\\', '/') : worktree + '/.'
    db.addProject('p', 'Project', '/repo')
    const session = { project_id: 'p', name: 'Session', branch: 'branch', worktree_path: worktree, status: 'idle' }
    db.addSession({ ...session, id: 's' })
    db.saveQuickNote('note', 's', 'session', 'local note')
    db.saveQuickNote('other', 's', 'agent', 'agent note')
    db.removeSession('s', worktree)
    db.close()
    db = new DatabaseService({ recoverOnStartup: true })
    await db.ensureReady()
    expect(db.getSession('s')).toBeUndefined()
    expect(db.getQuickNote('s', 'session')).toBeUndefined()
    expect(db.getQuickNote('s', 'agent')?.content).toBe('agent note')
    expect(db.isDetachedWorktree(variant)).toBe(true)
    expect(db.isDetachedWorktree(worktree + '-other')).toBe(false)
    db.addSession({ ...session, id: 'shell', type: 'quick-terminal' })
    expect(db.isDetachedWorktree(worktree)).toBe(true)
    db.addSession({ ...session, id: 'reimport' })
    expect(db.isDetachedWorktree(worktree)).toBe(true)
    db.addSession({ ...session, id: 'new' }, { createdWorktree: true })
    expect(db.isDetachedWorktree(worktree)).toBe(false)
  })

  it('leaves the saved database untouched if exporting fails', async () => {
    const internal = db as unknown as { db: { export: () => Uint8Array } }
    vi.spyOn(internal.db, 'export').mockImplementationOnce(() => { throw new Error('export failed') })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('export failed')
    await expectOriginalReadable()
  })

  it('preserves the old snapshot after a partially completed write', async () => {
    const writeFile = fs.writeFileSync.bind(fs)
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((file) => {
      writeFile(file, Buffer.from('incomplete database'))
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
    })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('disk full')
    await expectOriginalReadable()
  })

  it('preserves the old snapshot if flushing fails', async () => {
    vi.spyOn(fs, 'fsyncSync').mockImplementationOnce(() => { throw new Error('flush failed') })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('flush failed')
    await expectOriginalReadable()
  })

  it('preserves the old snapshot if closing the temporary file fails', async () => {
    vi.spyOn(fs, 'closeSync').mockImplementationOnce(() => { throw new Error('close failed') })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('close failed')
    await expectOriginalReadable()
  })

  it('preserves the old snapshot on a Windows sharing violation and allows retry', async () => {
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('file locked'), { code: 'EPERM' })
    })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('file locked')
    await expectOriginalReadable()
    db.setSetting('persistence-test', 'retried')
    db.close()
    db = new DatabaseService()
    await db.ensureReady()
    expect(db.getSetting('persistence-test')).toBe('retried')
  })

  it('does not delete a temporary file that this save did not create', () => {
    let collisionPath = ''
    const writeFile = fs.writeFileSync.bind(fs)
    vi.spyOn(fs, 'openSync').mockImplementationOnce((file) => {
      collisionPath = String(file)
      writeFile(file, 'unrelated temporary file')
      throw Object.assign(new Error('already exists'), { code: 'EEXIST' })
    })
    expect(() => db.setSetting('persistence-test', 'unsaved')).toThrow('already exists')
    expect(fs.readFileSync(databasePath)).toEqual(original)
    expect(fs.readFileSync(collisionPath, 'utf8')).toBe('unrelated temporary file')
  })

  it('preserves the provider-native Agent identity across database reopen', async () => {
    db.addAgent({ id: 'copilot-agent', name: 'Copilot', provider: 'copilot' })
    db.updateAgent('copilot-agent', { provider_session_id: '9ce2fa51-471a-4fa8-844d-ad7442379052' })
    db.close()
    db = new DatabaseService()
    await db.ensureReady()
    expect(db.getAgent('copilot-agent')).toMatchObject({ provider: 'copilot', provider_session_id: '9ce2fa51-471a-4fa8-844d-ad7442379052' })
  })
})
