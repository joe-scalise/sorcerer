import type { Project, Session } from '../types'

export function deletionMessage(session: Session, project: Project) {
  if (session.type === 'quick-terminal') return 'This removes the terminal and its notes. Project files and Git are untouched.'
  if (session.worktree_path === project.path) return 'This permanently deletes the session and its notes. Project files and Git are untouched.'
  return 'This permanently deletes the session and its notes. Sorcerer will try to commit changes and push the branch, then remove the worktree, including ignored files. The branch is kept even if the push fails.'
}
