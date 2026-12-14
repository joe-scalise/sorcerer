export const MAX_RESUME_HEALTH_BATCH = 128

export interface SessionResumeHealth {
  canResume: boolean
  restartOnly?: boolean
  level: 'ok' | 'warning'
  reason: string | null
  guidance: string[]
}
