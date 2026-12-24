// ── Core domain types (flat, matching DB schema) ──────────────────

export interface Project {
  id: string
  name: string
  path: string
  setup_script?: string | null
  sort_order?: number
  group_id?: string | null
  created_at?: number
}

export interface ProjectGroup {
  id: string
  name: string
  sort_order: number
}

export type { Session } from '../../shared/session'
export type { SessionResumeHealth } from '../../shared/resume-health'

export interface SessionDiagnostics {
  sessionId: string
  provider: string
  providerThreadId: string | null
  providerThreadLabel: string
  providerThreadSource: string | null
  resumeStatus: string | null
  resumeReason: string | null
  worktreePath: string | null
  lastOutputTail: string | null
  lastExitCode: number | null
  lastExitedAt: number | null
}

export interface ProviderSubAgent {
  threadId: string
  parentThreadId: string
  nickname: string | null
  role: string | null
  title: string
  status: string
  updatedAt: number | null
  createdAt: number | null
  depth: number
}

export interface ExternalSessionImportCandidate {
  id: string
  provider: string
  providerSessionId: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number | null
  branch: string
  model: string
  projectId: string | null
  projectName: string
  projectPath: string
  willCreateProject: boolean
}

// ── Team / task types (from file watcher) ─────────────────────────

export interface TeamConfig {
  name: string
  description?: string
  members: TeamMember[]
}

export interface TeamMember {
  name: string
  agentType?: string
  status?: string
  activeTask?: string
}

export interface TaskData {
  id: string
  subject: string
  description: string
  activeForm?: string
  status: string
  owner?: string
  blocks: string[]
  blockedBy: string[]
}

// ── Agent (standalone AI CLI session) ─────────────────────────────

export interface Agent {
  id: string
  name: string
  description: string
  system_prompt: string
  mcp_config: string
  bypass_permissions: number
  remote_control: number
  mission: string
  auto_start: number
  auto_restart: number
  restart_delay: number
  max_restarts: number
  schedule_minutes: number
  last_run_at: number | null
  group_id?: string | null
  status: 'active' | 'idle' | 'archived'
  pid: number | null
  team_name: string | null
  created_at: number
  provider?: string
  model?: string
}

export interface AgentGroup {
  id: string
  name: string
  sort_order: number
}

export interface ProviderInfo {
  id: string
  name: string
  apiKeyEnv: string | null
  binaryPath: string | null
  detected: boolean
  detectionError?: string
  supportsMcpConfig: boolean
  supportsModelOverride: boolean
  supportsRemoteControl: boolean
  supportsSystemPrompt: boolean
  models: string[]
  usesFallbackModels: boolean
  lastCheckedAt: number
  defaultModel: string
  isDefault: boolean
  skipUpdateChecks: boolean
}

// ── Quick Notes ────────────────────────────────────────────────────

export interface QuickNote {
  id: string
  parent_id: string
  parent_type: 'session' | 'agent'
  content: string
  created_at: number
  updated_at: number
}

// ── Split view — recursive binary tree ────────────────────────────

export type SplitLeaf = { type: 'leaf'; id: string; sessionId: string | null }
export type SplitBranch = {
  type: 'split'
  id: string
  direction: 'horizontal' | 'vertical'
  ratio: number
  /** A manually positioned divider bounds the area that can auto-balance. */
  manual?: boolean
  children: [SplitNode, SplitNode]
}
export type SplitNode = SplitLeaf | SplitBranch
