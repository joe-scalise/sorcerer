export const MAX_RESUME_HEALTH_BATCH = 128

export interface SessionResumeHealth {
  canResume: boolean
  restartOnly?: boolean
  deprecated?: boolean
  // Only set when an explicit Workspace check verified the pinned conversation
  // and any recorded branch, or found a reason to inspect them.
  workspace?: 'verified' | 'directory' | 'conversation' | 'branch'
  currentBranch?: string
  level: 'ok' | 'warning'
  reason: string | null
  guidance: string[]
}
