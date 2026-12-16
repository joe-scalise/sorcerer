import { MAX_RESUME_HEALTH_BATCH } from '../../../shared/resume-health'
import { useEffect, useMemo, useRef, useState } from 'react'
import { getApi } from '../api/client'
import type { ProviderSubAgent, Session, SessionResumeHealth } from '../types'

type GitStatus = ReturnType<ReturnType<typeof getApi>['session']['gitStatus']>
const pendingGit = new Map<string, GitStatus>()

export function readWorktreeStatus({ id, worktree_path: path }: Pick<Session, 'id' | 'worktree_path'>) {
  if (!path) return getApi().session.gitStatus(id)
  const existing = pendingGit.get(path)
  if (existing) return existing
  const result = getApi().session.gitStatus(id).finally(() => pendingGit.delete(path))
  pendingGit.set(path, result)
  return result
}

interface Query {
  id: string
  key: string
  interval?: number
}

interface Result<T> {
  key: string
  pending: Promise<T> | null
  next: number
  value?: T
}

// Keep pending reads across visibility changes. An old identity's response
// cannot overwrite the result for a newly launched session with the same ID.
function useSessionQueries<T>(queries: Query[], enabled: boolean, read: (id: string) => Promise<T>) {
  const cache = useRef(new Map<string, Result<T>>())
  const dirty = useRef(false)
  const [values, setValues] = useState<Record<string, T>>({})

  useEffect(() => {
    const entries = cache.current
    // The Workspace can remain visible while this project is hidden. Retire
    // stale checks immediately, without starting background reads.
    const keys = new Map(queries.map(q => [q.id, q.key]))
    for (const [id, entry] of entries) {
      if (keys.get(id) !== entry.key) {
        entries.delete(id)
        if (entry.value !== undefined) dirty.current = true
      }
    }
    const publish = () => {
      if (!dirty.current) return
      dirty.current = false
      const next: Record<string, T> = {}
      for (const [id, entry] of entries) {
        if (entry.value !== undefined) next[id] = entry.value
      }
      setValues(next)
    }
    publish()
    if (!enabled || !queries.length) return

    let cancelled = false
    let timer: number | undefined
    const refresh = async () => {
      const now = Date.now()
      const changed: Promise<void>[] = []
      for (const { id, key, interval } of queries) {
        let entry = entries.get(id)
        if (!entry) {
          entry = { key, pending: null, next: 0 }
          entries.set(id, entry)
        }
        if (entry.next > now) continue
        const current = entry
        current.pending ??= read(id)
        changed.push(current.pending.then(value => {
          // Empty subagent lists are common. Active rows still need their
          // age labels refreshed, even when the server data is unchanged.
          if (Array.isArray(value)) {
            if (!value.length && !(Array.isArray(current.value) && current.value.length)) return
          } else if (JSON.stringify(current.value) === JSON.stringify(value)) return
          current.value = value
          dirty.current = true
        }).catch(() => {
          // Preserve any previous warning on transient errors.
        }).finally(() => {
          current.pending = null
          current.next = interval ? Date.now() + interval : Infinity
        }))
      }
      await Promise.all(changed)
      if (cancelled) return
      publish()
      let due = Infinity
      for (const entry of entries.values()) due = Math.min(due, entry.next)
      if (Number.isFinite(due)) timer = window.setTimeout(refresh, Math.max(0, due - Date.now()))
    }
    void refresh()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [queries, enabled, read])
  return values
}

interface HealthRequest {
  resolve: (value: SessionResumeHealth) => void
  reject: (error: unknown) => void
}

const healthQueue = new Map<string, HealthRequest[]>()
let draining = false

// Collect all project effects from this render into bounded desktop IPC
// requests. Only one batch runs at a time, even during rapid layout changes.
async function drainHealthQueue() {
  while (healthQueue.size) {
    const batch = Array.from(healthQueue).slice(0, MAX_RESUME_HEALTH_BATCH)
    for (const [id] of batch) healthQueue.delete(id)
    try {
      const results = await getApi().session.resumeHealthBatch(batch.map(([id]) => id))
      batch.forEach(([, requests], i) => {
        const result = results[i]
        for (const request of requests) {
          if (result) request.resolve(result)
          else request.reject(new Error('Resume health unavailable'))
        }
      })
    } catch (error) {
      for (const [, requests] of batch) for (const request of requests) request.reject(error)
    }
  }
  draining = false
}

function readHealth(id: string): Promise<SessionResumeHealth> {
  const { session } = getApi()
  if (!session.resumeHealthBatch) return session.resumeHealth(id)
  return new Promise((resolve, reject) => {
    const requests = healthQueue.get(id) ?? []
    requests.push({ resolve, reject })
    healthQueue.set(id, requests)
    if (draining) return
    draining = true
    queueMicrotask(drainHealthQueue)
  })
}

const readAgents = (id: string) => getApi().session.listProviderSubAgents(id)

function projectQueries(sessions: Session[], expanded: boolean) {
  const health: Query[] = []
  const agents: Query[] = []
  // Direct sessions sharing a directory affect one another's recovery safety.
  const cwdCounts = new Map<string, number>()
  for (const s of sessions) {
    if (s.type !== 'quick-terminal' && s.status !== 'archived' && (!s.provider || s.provider === 'claude')) {
      cwdCounts.set(s.worktree_path, (cwdCounts.get(s.worktree_path) || 0) + 1)
    }
  }
  for (const s of sessions) {
    if (s.type === 'quick-terminal' || (s.status === 'archived' && !expanded)) continue
    const codex = s.provider === 'codex'
    const capturesIdentity = codex || s.provider === 'antigravity'
    health.push({
      id: s.id,
      key: JSON.stringify([s.status, s.provider, s.pid, s.started_at, s.last_exited_at, s.worktree_path,
        s.provider_session_id, s.provider_session_captured_at,
        s.claude_session_id, s.provider_session_source, s.resume_status, s.resume_reason,
        (!s.provider || s.provider === 'claude') && (cwdCounts.get(s.worktree_path) ?? 0) > (s.status === 'archived' ? 0 : 1)]),
      interval: capturesIdentity && s.status !== 'archived' && s.resume_status === 'launching' ? 5000 : undefined
    })
    if (codex && s.status !== 'archived' && s.provider_session_id) {
      agents.push({
        id: s.id,
        key: JSON.stringify([s.provider_session_id, s.status, s.provider_session_captured_at]),
        interval: 15000
      })
    }
  }
  return { health, agents }
}

export function useProjectActivity(sessions: Session[], visible: boolean, expanded: boolean) {
  const { health, agents } = useMemo(() => projectQueries(sessions, expanded), [sessions, expanded])
  const resumeHealthBySession = useSessionQueries<SessionResumeHealth>(health, visible, readHealth)
  const providerSubAgentsBySession = useSessionQueries<ProviderSubAgent[]>(agents, visible && expanded, readAgents)
  return { resumeHealthBySession, providerSubAgentsBySession }
}
