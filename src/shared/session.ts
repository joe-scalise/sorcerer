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
