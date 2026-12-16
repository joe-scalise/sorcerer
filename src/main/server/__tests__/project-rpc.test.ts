import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'os'
import path from 'node:path'
import { simpleGit } from 'simple-git'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRemoteClient } from '../../../renderer/src/api/remote-client'
import { registerIPC } from '../../ipc/handlers'
import type { HandlerServices } from '../../ipc/shared-handlers'
import { DatabaseService } from '../../services/database-service'
import { ApiServer } from '../api-server'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
const openDialog = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn), on: vi.fn() },
  app: { getAppPath: () => process.cwd(), getVersion: () => '0.0.0', isPackaged: false },
  dialog: { showOpenDialog: openDialog }, shell: {}
}))

const token = 'project-check-test'
const temp = path.resolve(os.tmpdir())
let directory: string
let db: DatabaseService
let server: ApiServer
let remote: ReturnType<typeof createRemoteClient>
const ipc = (method: string, ...args: unknown[]) => handlers.get(method)!({}, ...args)

beforeEach(async () => {
  directory = await mkdtemp(path.join(temp, 'sorcerer-project-check-'))
  vi.spyOn(os, 'homedir').mockReturnValue(directory)
  vi.stubEnv('COPILOT_HOME', path.join(directory, '.copilot'))
  db = new DatabaseService()
  await db.ensureReady()
  const services = {
    db, pty: { isRunning: () => false, onOutput: vi.fn(), onExit: vi.fn(), removeOutputListener: vi.fn(), removeExitListener: vi.fn() },
    fileWatcher: { onEvent: vi.fn() }, worktree: {}
  } as unknown as HandlerServices
  registerIPC(services.pty, services.db, services.worktree, services.fileWatcher)
  server = new ApiServer(services, { port: 0, bindAddress: '127.0.0.1', authToken: token })
  await server.start()
  const { port } = server.getHttpServer()!.address() as { port: number }
  remote = createRemoteClient(`http://127.0.0.1:${port}`, token)
})

afterEach(async () => {
  server?.stop()
  db?.close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  if (directory && path.dirname(directory) === temp && path.basename(directory).startsWith('sorcerer-project-check-')) {
    await rm(directory, { recursive: true, force: true })
  }
})

async function expectGit(id: string, hasGit: boolean, hasCommits: boolean) {
  const expected = { hasGit, hasCommits }
  await expect(ipc('project:check-git', id)).resolves.toEqual(expected)
  await expect(remote.project.checkGit(id)).resolves.toEqual(expected)
}

it('mounts shared terminal subscriptions and selects sessions without a desktop popout', async () => {
  const unsubscribe = [
    remote.terminal.onAgentRestarted(vi.fn()),
    remote.terminal.onAgentRunComplete(vi.fn()),
    remote.terminal.onResumeFailed(vi.fn())
  ]
  for (const cleanup of unsubscribe) cleanup()
  await expect(remote.popout.assignToSelectionTarget('browser')).resolves.toBe(false)
  const request = vi.spyOn(globalThis, 'fetch')
  await expect(remote.settings.get('display_name')).resolves.toBeUndefined()
  expect(request).not.toHaveBeenCalled()
  db.setSetting('theme', 'default')
  await expect(remote.settings.get('theme')).resolves.toBe('default')
  expect(request).toHaveBeenCalledOnce()
})

it('uses the desktop sidebar checks for remote subagents and batched recovery', async () => {
  const ids = ['missing', 'also-missing']
  const request = vi.spyOn(globalThis, 'fetch')
  const checks = await remote.session.resumeHealthBatch(ids)
  expect(request).toHaveBeenCalledOnce()
  expect(checks).toEqual(await ipc('session:resume-health-batch', ids))
  expect(checks).toHaveLength(2)
  await expect(remote.session.listProviderSubAgents(ids[0])).resolves.toEqual([])
})

it('requests strict group checks over desktop and browser without changing ordinary resume checks', async () => {
  db.addProject('p', 'Workspace', directory)
  const row = { id: 's', name: 'Write docs', project_id: 'p', branch: '', worktree_path: directory, status: 'idle' }
  db.addSession({ ...row, provider: 'claude' })
  expect((await remote.session.resumeHealthBatch(['s']))[0]?.canResume).toBe(true)
  const strict = await remote.session.resumeHealthBatch(['s'], 'workspace')
  expect(strict).toEqual(await ipc('session:resume-health-batch', ['s'], 'workspace'))
  expect(strict[0]).toMatchObject({ canResume: false, workspace: 'conversation' })
  expect(db.getSession('s')?.claude_session_id).toBeFalsy()
})

it('honors attached terminals and stale confirmations across desktop and browser Workspace actions', async () => {
  db.addProject('p', 'Workspace', directory)
  const data = { project_id: 'p', branch: 'main', worktree_path: directory, status: 'idle' }
  const target = db.addSession({ ...data, id: 's', name: 'Session' })
  db.addSession({ ...data, id: 't', name: 'Shell', type: 'quick-terminal', parent_session_id: 's' })
  const command = { target, projectPath: directory }
  await expect(remote.session.manage({ ...command, action: 'delete' })).rejects.toThrow('attached terminals')
  expect(db.getSession('s')).toBeDefined()
  await ipc('session:delete', 't')
  const archived = await remote.session.manage({ ...command, action: 'archive' })
  expect(archived?.status).toBe('archived')
  await expect(ipc('session:manage', { ...command, action: 'delete' })).rejects.toThrow('changed')
  const restored = await ipc('session:manage', { ...command, action: 'restore', target: archived })
  expect(restored.status).toBe('idle')
  await remote.session.manage({ ...command, target: restored, action: 'delete' })
  expect(db.listSessions('p')).toEqual([])
  expect(db.getProject('p').path).toBe(directory)
})

it('preserves the original project and custom name across the desktop picker and browser', async () => {
  const folder = path.join(directory, 'Folder')
  await mkdir(folder)
  const original = await remote.project.addPath(folder + path.sep, 'Custom name')
  expect(original).toMatchObject({ id: expect.any(String), path: folder, name: 'Custom name' })
  const variant = process.platform === 'win32' ? folder.replaceAll('\\', '/').toUpperCase() : folder
  await expect(ipc('project:addPath', variant + '/./', 'Different name')).resolves.toEqual(original)
  openDialog.mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
  await expect(ipc('project:add')).resolves.toEqual(original)
  openDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  await expect(ipc('project:add')).resolves.toBeNull()
  expect(db.listProjects()).toEqual([original])
})

it('inserts one project for simultaneous desktop and browser requests', async () => {
  const folder = path.join(directory, 'shared')
  await mkdir(folder)
  const [a, b] = await Promise.all([ipc('project:addPath', folder), remote.project.addPath(folder + '/')])
  expect(a.name).toBe('shared')
  expect(a.id).toBe(b.id)
  expect(db.listProjects()).toEqual([a])
})

it('honors platform case rules when comparing older paths with trailing separators', async () => {
  const folder = path.join(directory, 'app')
  const variant = path.join(directory, 'App')
  await mkdir(folder)
  await mkdir(variant, { recursive: true })
  const original = db.addProject('original', 'Custom name', folder + path.sep)
  await expect(remote.project.addPath(folder)).resolves.toEqual(original)
  const result = await remote.project.addPath(variant)
  expect(result.id === original.id).toBe(process.platform === 'win32')
})

it('rejects files, missing folders and blank paths before writing a project', async () => {
  const file = path.join(directory, 'a-file')
  await writeFile(file, '')
  openDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
  await expect(ipc('project:add')).rejects.toThrow('Select a folder')
  for (const invalid of [file, path.join(directory, 'missing'), '  ']) {
    await expect(ipc('project:addPath', invalid)).rejects.toThrow('folder')
    await expect(remote.project.addPath(invalid)).rejects.toThrow(/400.*invalid_project_path/)
  }
  expect(db.listProjects()).toEqual([])
})

it.each(['desktop', 'browser'])('awaits one new project when importing two %s conversations', async transport => {
  const folder = path.join(directory, 'new project')
  await mkdir(folder)
  const ids = [randomUUID(), randomUUID(), randomUUID()]
  for (const sessionId of ids) {
    const session = path.join(directory, '.copilot', 'session-state', sessionId)
    const cwd = sessionId === ids[2] ? folder + path.sep : folder
    await mkdir(session, { recursive: true })
    await writeFile(path.join(session, 'events.jsonl'), JSON.stringify({
      type: 'session.start', data: { sessionId, context: { cwd } }
    }))
  }
  const candidates = ids.slice(0, 2).map(id => 'copilot:' + id)
  const imported = transport === 'desktop' ? await ipc('session:import', candidates) : await remote.session.import(candidates)
  expect(db.listProjects()).toHaveLength(1)
  const [project] = db.listProjects()
  expect(project.path).toBe(folder)
  expect(imported).toHaveLength(2)
  for (const item of imported) expect(item.project_id).toBe(project.id)
  expect(db.listSessions(project.id)).toHaveLength(2)
  const remaining = await remote.session.scanImports(project.id)
  expect(remaining).toMatchObject([{ projectId: project.id, willCreateProject: false, providerSessionId: ids[2] }])
})

it.each(['desktop', 'browser'])('removes only Sorcerer data for a %s CLI import', async transport => {
  const folder = path.join(directory, 'project')
  const thread = randomUUID()
  const dir = path.join(directory, '.copilot', 'session-state', thread)
  await mkdir(folder)
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'events.jsonl')
  const transcript = JSON.stringify({ type: 'session.start', data: { sessionId: thread, context: { cwd: folder } } })
  await writeFile(file, transcript)
  const [target] = await remote.session.import(['copilot:' + thread])
  await ipc('quick-notes:save', 'note', target.id, 'session', 'local notes')
  expect(db.getQuickNote(target.id, 'session')?.content).toBe('local notes')
  const command = { action: 'remove' as const, target, projectPath: folder }
  if (transport === 'desktop') await ipc('session:manage', command)
  else await remote.session.manage(command)
  expect(db.getSession(target.id)).toBeUndefined()
  expect(db.getQuickNote(target.id, 'session')).toBeUndefined()
  await ipc('quick-notes:save', 'note', target.id, 'session', 'late autosave')
  expect(db.getQuickNote(target.id, 'session')).toBeUndefined()
  expect(await readFile(file, 'utf8')).toBe(transcript)
  expect(await remote.session.scanImports(target.project_id)).toMatchObject([{ providerSessionId: thread }])
  const [again] = await remote.session.import(['copilot:' + thread])
  expect(again.id).not.toBe(target.id)
  expect(again.provider_session_id).toBe(thread)
  expect(db.getQuickNote(again.id, 'session')).toBeUndefined()
})

it('uses the same project IDs and Git state for desktop and browser session creation', async () => {
  const repo = path.join(directory, 'project with spaces')
  await mkdir(repo)
  db.addProject('project', 'Project', repo)
  await expectGit('project', false, false)
  const git = simpleGit(repo)
  await git.init(['--initial-branch=main'])
  await expectGit('project', true, false)
  await git.raw(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-m', 'Initial'])
  await expectGit('project', true, true)
  await git.raw(['pack-refs', '--all', '--prune'])
  await expectGit('project', true, true)
  // An unregistered path must never substitute for a project ID.
  await expectGit(repo, false, false)
  const linked = path.join(directory, 'linked')
  await git.raw(['worktree', 'add', '--detach', linked])
  db.addProject('linked', 'Linked', linked)
  await expectGit('linked', true, true)
}, 30_000)

it('reports an invalid Git directory instead of promising a direct session in the project folder', async () => {
  const broken = path.join(directory, 'broken')
  await mkdir(broken)
  await writeFile(path.join(broken, '.git'), 'gitdir: missing\n')
  db.addProject('broken', 'Broken', broken)
  await expect(ipc('project:check-git', 'broken')).rejects.toThrow('Could not check Git')
  await expect(remote.project.checkGit('broken')).rejects.toThrow()
})
