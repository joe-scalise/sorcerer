import { describe, expect, it, vi } from 'vitest'
import { deleteSession, manageWorkspaceSession, removeProject, restartSession, type HandlerServices } from '../../ipc/shared-handlers'
import type { Session, WorkspaceCommand } from '../../../shared/session'

function setup(changes: Partial<Session> = {}) {
  const row: Session = {
    id: 's', name: 'Fix billing', status: 'idle', branch: 'main', project_id: 'a', worktree_path: '/repo',
    ...changes
  }
  const db = {
    getSession: () => row,
    getProject: () => ({ path: '/repo' }),
    listProjects: () => [{ path: '/repo' }],
    listSessions: vi.fn(() => [row]),
    hasAttachedTerminals: vi.fn(() => false),
    updateSession: vi.fn((_id: string, changes: Partial<Session>) => Object.assign(row, changes)),
    removeSession: vi.fn(),
    removeProject: vi.fn()
  }
  const pty = { isRunning: vi.fn(() => false), killSessionAndWait: vi.fn() }
  const worktree = { validateWorktreePath: vi.fn(), autoCommit: vi.fn(), pushBranch: vi.fn(), remove: vi.fn() }
  const services = { db, pty, worktree } as unknown as HandlerServices
  const submit = (action: WorkspaceCommand['action'], target = { ...row }) =>
    manageWorkspaceSession(services, { action, projectPath: '/repo', target })
  return { row, db, pty, worktree, services, submit }
}

describe('Workspace cleanup', () => {
  it('archives and restores locally, without launching, committing or pushing', async () => {
    const { submit, pty, worktree } = setup({ worktree_path: '/folder' })
    expect(await submit('archive')).toMatchObject({ status: 'archived', pid: null, archived_at: expect.any(Number) })
    await expect(submit('archive')).rejects.toThrow('Only idle')
    expect(await submit('restore')).toMatchObject({ status: 'idle', archived_at: null })
    await expect(submit('restore')).rejects.toThrow()
    expect(pty.killSessionAndWait).not.toHaveBeenCalled()
    expect(worktree.autoCommit).not.toHaveBeenCalled()
    expect(worktree.pushBranch).not.toHaveBeenCalled()
  })

  it('rejects stale confirmations, running processes and simultaneous starts', async () => {
    const { submit, pty, row, db, services } = setup()
    const original = { ...row }
    row.last_exited_at = 9500
    await expect(submit('remove', original)).rejects.toThrow('changed')
    pty.isRunning.mockReturnValue(true)
    await expect(submit('archive')).rejects.toThrow('running')
    await expect(submit('remove')).rejects.toThrow('running')
    pty.isRunning.mockReturnValue(false)
    row.status = 'active'
    await expect(submit('remove')).rejects.toThrow('running')
    expect(db.removeSession).not.toHaveBeenCalled()
    row.status = 'idle'
    const deletion = submit('remove')
    await expect(restartSession(services, row.id)).rejects.toThrow('already')
    await deletion
    expect(db.removeSession).toHaveBeenCalledOnce()
    expect(pty.killSessionAndWait).not.toHaveBeenCalled()
  })

  it('leaves shared worktrees intact and only unlinks the requested entry', async () => {
    const { db, submit, row, worktree } = setup({ worktree_path: '/folder' })
    db.hasAttachedTerminals.mockReturnValue(true)
    await expect(submit('archive')).rejects.toThrow('attached')
    await expect(submit('remove')).rejects.toThrow('attached')
    expect(db.removeSession).not.toHaveBeenCalled()
    db.hasAttachedTerminals.mockReturnValue(false)
    db.listSessions.mockReturnValue([row, { ...row, id: 'other', status: 'archived' }])
    await submit('remove')
    expect(db.removeSession).toHaveBeenCalledWith('s', '/folder')
    expect(worktree.autoCommit).not.toHaveBeenCalled()
    expect(worktree.pushBranch).not.toHaveBeenCalled()
    expect(worktree.remove).not.toHaveBeenCalled()
  })

  it('keeps a running provider and attached terminals safe through the legacy sidebar API', async () => {
    const { db, services, pty, row, worktree } = setup({ worktree_path: '/folder' })
    db.hasAttachedTerminals.mockReturnValue(true)
    await expect(deleteSession(services, row.id)).rejects.toThrow('attached')
    db.hasAttachedTerminals.mockReturnValue(false)
    pty.isRunning.mockReturnValue(true)
    await expect(deleteSession(services, row.id)).rejects.toThrow('Exit the CLI')
    pty.isRunning.mockReturnValue(false)
    row.status = 'active'
    await expect(deleteSession(services, row.id)).rejects.toThrow('Exit the CLI')
    expect(pty.killSessionAndWait).not.toHaveBeenCalled()
    expect(db.removeSession).not.toHaveBeenCalled()
    row.status = 'idle'
    await deleteSession(services, row.id)
    expect(db.removeSession).toHaveBeenCalledWith('s', '/folder')
    expect(worktree.remove).not.toHaveBeenCalled()
  })

  it('reports a failed save without exposing local details or attempting Git cleanup', async () => {
    const { db, submit, worktree } = setup({ worktree_path: '/folder' })
    db.removeSession.mockImplementation(() => { throw new Error('disk failure in /private') })
    await expect(submit('remove')).rejects.toThrow('Could not save the removal. The session and its notes were kept. Please try again.')
    expect(worktree.autoCommit).not.toHaveBeenCalled()
    expect(worktree.pushBranch).not.toHaveBeenCalled()
    expect(worktree.remove).not.toHaveBeenCalled()
  })

  it('only stops a running shell on explicit Close terminal', async () => {
    const { db, services, pty, row, worktree, submit } = setup({ type: 'quick-terminal', status: 'active' })
    pty.isRunning.mockReturnValue(true)
    await expect(submit('remove')).rejects.toThrow('running')
    expect(pty.killSessionAndWait).not.toHaveBeenCalled()
    await deleteSession(services, row.id)
    expect(pty.killSessionAndWait).toHaveBeenCalledWith(row.id)
    expect(db.removeSession).toHaveBeenCalledWith(row.id, undefined)
    expect(worktree.autoCommit).not.toHaveBeenCalled()
    expect(worktree.remove).not.toHaveBeenCalled()
  })

  it('protects the project when one of its terminals is still running', () => {
    const { db, services, pty } = setup()
    pty.isRunning.mockReturnValue(true)
    expect(() => removeProject(services, 'a')).toThrow('Stop the running sessions')
    expect(db.removeProject).not.toHaveBeenCalled()
    pty.isRunning.mockReturnValue(false)
    removeProject(services, 'a')
    expect(db.removeProject).toHaveBeenCalledWith('a')
  })

  it('never treats a terminal archive as permission to delete', async () => {
    const { db, submit, worktree } = setup({ type: 'quick-terminal', worktree_path: '/other' })
    await expect(submit('archive')).rejects.toThrow()
    expect(db.removeSession).not.toHaveBeenCalled()
    await submit('delete')
    expect(db.removeSession).toHaveBeenCalledWith('s', undefined)
    expect(worktree.remove).not.toHaveBeenCalled()
  })
})
