import type { WorkspaceCommand } from '../../../shared/session'
import { sameLocalPath } from '../../../shared/worktree-branch'
import type { Project, Session } from '../types'

export const removeSessionLabel = 'Remove from Sorcerer'

export function removalMessage(session: Session, project: Project) {
  if (session.type === 'quick-terminal') return 'This closes the terminal and removes its Quick Notes. Files and Git are untouched.'
  const kept = sameLocalPath(session.worktree_path, project.path)
    ? 'Your CLI history and project files stay intact.'
    : 'Your CLI history, files, worktree and branch stay intact.'
  return `This permanently removes the Sorcerer entry and its Quick Notes. ${kept} Nothing is committed or pushed.`
}

export function sessionCommand(action: WorkspaceCommand['action'], session: Session, project: Project): WorkspaceCommand {
  const { id, name, status, project_id, worktree_path, branch, type, started_at, last_exited_at } = session
  return {
    action, projectPath: project.path,
    target: { id, name, status, project_id, worktree_path, branch, type, started_at, last_exited_at }
  }
}
