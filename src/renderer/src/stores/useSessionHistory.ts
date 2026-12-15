import { useEffect, useRef } from 'react'
import { create } from 'zustand'
import type { Session } from '../types'
import type { SessionVisit } from '../utils/sessionHistory'

export const HISTORY_KEY = 'sorcerer-session-history'
export const VISIT_LIMIT = 120

interface HistoryData {
  recording: boolean
  visits: SessionVisit[]
}

export function readHistory(): HistoryData {
  try {
    const data = JSON.parse(localStorage.getItem(HISTORY_KEY) || '{}')
    const visits: SessionVisit[] = []
    if (Array.isArray(data.visits)) {
      for (const v of data.visits) {
        if (!v || typeof v.id !== 'string' || !v.id || v.id.length > 256 ||
            !Number.isSafeInteger(v.at) || v.at <= 0 || v.at > 8640000000000000) continue
        visits.push({ id: v.id, at: v.at })
        if (visits.length === VISIT_LIMIT) break
      }
    }
    return { recording: data.recording !== false, visits }
  } catch {
    return { recording: true, visits: [] }
  }
}

interface SessionHistory extends HistoryData {
  storageFailed: boolean
  record: (id: string) => void
  setRecording: (enabled: boolean) => void
  clear: () => void
  forget: (ids: ReadonlySet<string>) => void
}

// Independent of the layout store so resizing a pane never writes the visit log.
export const useSessionHistory = create<SessionHistory>((set, get) => {
  const save = (visits: SessionVisit[], recording = get().recording) => {
    let storageFailed = false
    try {
      if (!visits.length && recording) localStorage.removeItem(HISTORY_KEY)
      else localStorage.setItem(HISTORY_KEY, JSON.stringify({ recording, visits }))
    } catch {
      storageFailed = true
    }
    set({ visits, recording, storageFailed })
  }
  return {
    ...readHistory(),
    storageFailed: false,
    record: id => {
      const { visits, recording } = get()
      if (!recording || visits[0]?.id === id) return
      save([{ id, at: Date.now() }, ...visits.slice(0, VISIT_LIMIT - 1)])
    },
    setRecording: enabled => save(get().visits, enabled),
    clear: () => save([]),
    forget: ids => {
      const { visits } = get()
      const kept = visits.filter(v => !ids.has(v.id))
      if (kept.length !== visits.length) save(kept)
    }
  }
})

// MainContent mounts after workspace restore. A restored selection, a repaint,
// and an exit or status refresh of the same session are not switches.
export function useRecordVisit(session: Session | undefined) {
  const id = session && !session.agentId && session.type !== 'quick-terminal' &&
    (session.status === 'active' || session.status === 'idle') ? session.id : null
  const previous = useRef(id)
  useEffect(() => {
    if (id && previous.current !== id) useSessionHistory.getState().record(id)
    previous.current = id
  }, [id])
}
