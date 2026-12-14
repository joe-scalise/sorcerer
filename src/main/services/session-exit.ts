import type { DatabaseService } from './database-service'
import type { ProviderSessionBackend } from './provider-session-backend'
import { getTerminalOutputTail } from './terminal-output-utils'
import type { Session } from '../../shared/session'

// updateSession synchronously exports the entire database. Combine the known
// exit fields in one snapshot before any asynchronous thread recovery.
export function persistSessionExit(
  db: Pick<DatabaseService, 'updateSession'>,
  session: { id: string; status: string; type?: string; provider_session_id?: string | null },
  output: string,
  exitCode: number,
  backend: Pick<ProviderSessionBackend, 'label' | 'validate'> | undefined,
  resolveCwd: () => string | null
): Session | undefined {
  const quick = session.type === 'quick-terminal'
  const updates: Parameters<DatabaseService['updateSession']>[1] = {
    last_output_tail: getTerminalOutputTail(output, quick ? 1200 : 4000) || null,
    last_exit_code: exitCode,
    last_exited_at: Math.floor(Date.now() / 1000)
  }
  if (session.status !== 'archived' && session.status !== 'deleted') {
    updates.status = 'idle'
    updates.pid = null
  }
  let saved: Session | undefined
  try {
    if (backend && !quick) {
      const cwd = resolveCwd()
      const valid = !!cwd && backend.validate(session.provider_session_id, cwd)
      updates.resume_status = valid ? 'ready' : 'degraded'
      updates.resume_reason = valid ? null : `${backend.label} was not saved or no longer matches the working directory.`
      updates.provider_session_validated_at = valid ? Math.floor(Date.now() / 1000) : null
    }
  } finally {
    // Save even when validation throws. The caller still receives the error
    // and can block a managed update if persistence failed.
    saved = db.updateSession(session.id, updates)
  }
  return saved
}
