import type { Session } from '../types'

export interface SessionVisit {
  id: string
  at: number
}

export const MAX_LANES = 4

export interface HistoryRow {
  session?: Session
  at: number
  skipped: number
  returnedAfter: number
  awayMs: number
  lane: number
  through: number[]
  continues: boolean
}

// Visits and rows are newest first. Resolve current session metadata at display time.
export function buildHistory(
  visits: SessionVisit[], inventory: Session[], matches: (session: Session) => boolean = () => true
): HistoryRow[] {
  const byId = new Map(inventory.map(s => [s.id, s]))
  const rows: HistoryRow[] = []
  const seen = new Map<string, { row: number; index: number }>()
  const lastRowInLane: number[] = []
  const available = visits.filter(visit => byId.has(visit.id))
    .filter((visit, i, all) => visit.id !== all[i - 1]?.id)
  let skipped = 0

  for (const [index, visit] of available.entries()) {
    const session = byId.get(visit.id)!
    if (!matches(session)) {
      skipped++
      continue
    }
    if (skipped && rows.length) {
      rows.push({
        at: available[index - skipped].at, skipped, lane: rows.at(-1)!.lane,
        returnedAfter: 0, awayMs: 0, through: [], continues: false
      })
    }
    skipped = 0

    const previous = seen.get(session.id)
    let lane = previous ? lastRowInLane.indexOf(previous.row) : -1
    if (previous) {
      const newer = rows[previous.row]
      const others = new Set(available.slice(previous.index + 1, index).map(v => v.id))
      newer.returnedAfter = others.size
      newer.awayMs = Math.max(0, newer.at - available[index - 1].at)
      // A connector only spans two visits if the lane wasn't reused in between.
      if (lane >= 0) {
        newer.continues = true
        for (let i = previous.row + 1; i < rows.length; i++) {
          if (rows[i].lane !== lane) rows[i].through.push(lane)
        }
      }
    }
    if (lane < 0) {
      // Recycle the least recently drawn lane when the graph is full.
      lane = lastRowInLane.length < MAX_LANES ? lastRowInLane.length : lastRowInLane.indexOf(Math.min(...lastRowInLane))
    }
    const row = { session, at: visit.at, skipped: 0, lane, returnedAfter: 0, awayMs: 0, through: [], continues: false }
    lastRowInLane[lane] = rows.length
    seen.set(session.id, { row: rows.length, index })
    rows.push(row)
  }
  return rows
}
