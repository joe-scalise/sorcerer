import { useEffect, useMemo, useState } from 'react'
import { getApi } from '../api/client'
import type { Project, Session, SessionResumeHealth } from '../types'

type Checks = Map<string, SessionResumeHealth | null>
const batchSize = 16

// Explicit group views get a read-only snapshot. Do not put it in the
// sidebar cache or let a result for an old provider identity replace a new one.
export function useGroupResumeChecks(
  groupId: string | null | undefined, projects: Map<string, Project>, sessions: Session[]
) {
  const [revision, setRevision] = useState(0)
  const [snapshot, setSnapshot] = useState<{ key: string; checks: Checks }>()
  const { key, ids } = useMemo(() => {
    const items = groupId ? sessions.filter(s => !s.agentId && s.status === 'idle' && s.type !== 'quick-terminal'
      && projects.get(s.project_id)?.group_id === groupId) : []
    return {
      ids: items.map(s => s.id),
      key: JSON.stringify([groupId, revision, items.map(s => [s.id, s.project_id, s.worktree_path, s.branch,
        s.provider, s.claude_session_id, s.provider_session_id, s.provider_session_captured_at,
        s.resume_status, s.pid, s.started_at, s.last_exited_at])])
    }
  }, [groupId, projects, sessions, revision])

  useEffect(() => {
    if (!ids.length) {
      setSnapshot(undefined)
      return
    }
    let cancelled = false
    const checks: Checks = new Map()
    async function run() {
      for (let i = 0; i < ids.length; i += batchSize) {
        const batch = ids.slice(i, i + batchSize)
        let results: Array<SessionResumeHealth | null> = []
        try {
          const response = await getApi().session.resumeHealthBatch(batch, 'workspace')
          if (Array.isArray(response) && response.length === batch.length) results = response
        } catch { /* Missing checks stay unverified. */ }
        if (cancelled) return
        batch.forEach((id, j) => checks.set(id, results[j] ?? null))
        setSnapshot({ key, checks: new Map(checks) })
      }
    }
    void run()
    return () => { cancelled = true }
    // The key includes the ordered IDs. Renaming a session or filtering must not start new reads.
  }, [key])

  const results = snapshot?.key === key ? snapshot.checks : undefined
  return {
    results,
    count: ids.length,
    pending: ids.length > (results?.size ?? 0),
    refresh: () => setRevision(n => n + 1)
  }
}

export function groupSessionStatus(s: Session, check?: SessionResumeHealth | null) {
  if (s.status === 'active') return { label: 'Focus', review: false }
  if (s.status !== 'idle' || s.type === 'quick-terminal') return null
  if (s.provider === 'gemini' || check?.deprecated) return { label: 'Deprecated', review: false }
  if (check === undefined) return { label: 'Checking…', review: false }
  if (check?.restartOnly) return { label: 'New session only', review: false }
  if (check?.workspace === 'verified' && check.level === 'ok' && check.canResume) return { label: 'Resume available', review: false }
  const label = check?.workspace === 'branch' ? 'Check branch'
    : check?.workspace === 'directory' ? 'Check folder'
    : check?.workspace === 'conversation' ? 'Check conversation' : 'Check resume'
  return { label, review: true }
}
