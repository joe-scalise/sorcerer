import { describe, expect, it } from 'vitest'
import { removalMessage } from '../sessionCleanup'
import { sameWorkspaceTarget, type WorkspaceCommand } from '../../../../shared/session'
import type { Project, Session } from '../../types'

describe('sessionCleanup direct-path normalization', () => {
  const project: Project = {
    id: 'p1',
    name: 'sorcerer',
    path: 'C:\\Users\\joe\\dev\\sorcerer'
  }

  it('treats Windows drive-letter casing and mixed slashes as a direct main-repo checkout', () => {
    const direct: Session = {
      id: 's1',
      project_id: 'p1',
      name: 'main',
      branch: 'main',
      worktree_path: 'c:/users/joe/dev/sorcerer/',
      status: 'idle'
    }
    expect(removalMessage(direct, project)).toContain('Your CLI history and project files stay intact.')
    expect(removalMessage(direct, project)).not.toContain('worktree and branch')
  })

  it('treats a separate worktree path as non-direct', () => {
    const worktree: Session = {
      id: 's2',
      project_id: 'p1',
      name: 'feat',
      branch: 'feat/test',
      worktree_path: 'C:\\Users\\joe\\.sorcerer\\worktrees\\sorcerer\\feat',
      status: 'idle'
    }
    expect(removalMessage(worktree, project)).toContain('Your CLI history, files, worktree and branch stay intact.')
  })

  it('matches workspace targets with normalized Windows paths while keeping distinct paths separate', () => {
    const base: WorkspaceCommand['target'] = {
      id: 's1',
      name: 'main',
      status: 'idle',
      project_id: 'p1',
      worktree_path: 'C:\\Users\\joe\\dev\\sorcerer',
      branch: 'main',
      type: 'session',
      started_at: 100,
      last_exited_at: 200
    }
    expect(sameWorkspaceTarget(base, { ...base, worktree_path: 'c:/users/joe/dev/sorcerer/' })).toBe(true)
    expect(sameWorkspaceTarget(base, { ...base, worktree_path: 'C:\\Users\\joe\\dev\\sorcerer-evil' })).toBe(false)
    expect(sameWorkspaceTarget({ ...base, worktree_path: '' }, { ...base, worktree_path: '' })).toBe(true)
    expect(sameWorkspaceTarget({ ...base, worktree_path: '' }, base)).toBe(false)
  })
})
