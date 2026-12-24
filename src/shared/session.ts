import { sameLocalPath } from './worktree-branch'

// Flat session snapshot returned by the database and desktop IPC.
export interface Session {
  id: string
  project_id: string
  name: string
  branch: string
  worktree_path: string
  status: 'active' | 'idle' | 'archived' | 'deleted'
  type?: 'session' | 'quick-terminal'
  parent_session_id?: string | null
  agentId?: string
  team_name?: string | null
  bypass_permissions?: number
  remote_control?: number
  pid?: number | null
  created_at?: number
  started_at?: number | null
  archived_at?: number | null
  claude_session_id?: string | null
  provider_session_id?: string | null
  provider_session_captured_at?: number | null
  provider_session_validated_at?: number | null
  provider_session_source?: string | null
  resume_status?: 'launching' | 'ready' | 'degraded' | 'unsupported' | null
  resume_reason?: string | null
  last_output_tail?: string | null
  last_exit_code?: number | null
  last_exited_at?: number | null
  provider?: string
  model?: string
}

// Keep destructive confirmations tied to the exact session and project shown.
// Never send transcript tails or provider credentials back with a command.
export type WorkspaceCommand = {
  // Older clients send 'delete'. Use 'remove' so an older host cannot
  // interpret a local-only confirmation as permission to remove a checkout.
  action: 'archive' | 'restore' | 'remove' | 'delete'
  projectPath: string
  target: Pick<Session, 'id' | 'name' | 'status' | 'project_id' | 'worktree_path' | 'branch' | 'type' | 'started_at' | 'last_exited_at'>
}

export function sameWorkspaceTarget(a: WorkspaceCommand['target'], b: WorkspaceCommand['target']) {
  return a.id === b.id && a.status === b.status && a.name === b.name && a.type === b.type &&
    a.project_id === b.project_id &&
    (a.worktree_path === b.worktree_path || sameLocalPath(a.worktree_path, b.worktree_path)) &&
    a.branch === b.branch &&
    a.started_at === b.started_at && a.last_exited_at === b.last_exited_at
}
