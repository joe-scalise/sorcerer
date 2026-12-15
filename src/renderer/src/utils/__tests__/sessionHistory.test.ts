import { describe, expect, it } from 'vitest'
import { buildHistory, MAX_LANES, type SessionVisit } from '../sessionHistory'
import type { Session } from '../../types'

const visits = (...ids: string[]): SessionVisit[] => ids.map((id, i) => ({ id, at: 100000 - i * 1000 }))
const inventory = (names: string[]) => names.map(id => ({
  id, name: id, project_id: 'p', branch: 'main', worktree_path: '/p', status: 'idle'
} as Session))

describe('session history graph, newest visit first', () => {
  it('keeps sessions on their own lanes across a detour and counts distinct other sessions', () => {
    const rows = buildHistory(visits('a', 'b', 'c', 'b', 'a'), inventory(['a', 'b', 'c']))
    expect(rows.map(r => r.lane)).toEqual([0, 1, 2, 1, 0])
    expect(rows.map(r => r.returnedAfter)).toEqual([2, 1, 0, 0, 0])
    expect(rows[2].through).toEqual(expect.arrayContaining([0, 1]))
    expect(rows[0].continues).toBe(true)
    expect(rows[4].continues).toBe(false)
    // The time away starts when the other session was selected, not when A was opened.
    expect(rows[0].awayMs).toBe(3000)
    expect(rows[1].awayMs).toBe(1000)
  })

  it('shows a single gap between visible visits and never reveals sessions outside the filter', () => {
    const all = visits('hidden', 'a', 'b', 'c', 'b', 'a', 'hidden')
    const rows = buildHistory(all, inventory(['hidden', 'a', 'b', 'c']), s => s.id === 'a')
    expect(rows.map(row => row.session?.id)).toEqual(['a', undefined, 'a'])
    expect(rows[1].skipped).toBe(3)
    expect(rows[0].returnedAfter).toBe(2)
    expect(rows[0].awayMs).toBe(3000)
    expect(JSON.stringify(rows)).not.toContain('hidden')
    expect(buildHistory(all, inventory(['a', 'b']), () => false)).toEqual([])
  })

  it('does not infer visits from creation dates or keep rows for removed sessions', () => {
    expect(buildHistory([], inventory(['a']))).toEqual([])
    const rows = buildHistory(visits('a', 'removed', 'b'), inventory(['a', 'b', 'unvisited']))
    expect(rows.map(r => r.session?.id)).toEqual(['a', 'b'])
    expect(rows[0].returnedAfter).toBe(0)
  })

  it('does not manufacture a return when removal leaves two consecutive visits to the same session', () => {
    const rows = buildHistory(visits('a', 'gone', 'a'), inventory(['a']))
    expect(rows).toHaveLength(1)
    expect(rows[0].at).toBe(100000)
    expect(rows[0].returnedAfter).toBe(0)
  })

  it('reuses lanes without linking unrelated sessions or growing with the number of projects', () => {
    const ids = Array.from({ length: 40 }, (_, i) => 's' + i)
    const rows = buildHistory(visits(...ids, ...ids), inventory(ids))
    expect(Math.max(...rows.map(r => r.lane))).toBeLessThan(MAX_LANES)
    expect(rows.every((row, i) => i === 0 || rows[i-1].lane !== row.lane)).toBe(true)
    expect(rows.every(row => !row.through.length)).toBe(true)
    expect(rows[0].returnedAfter).toBe(39)
  })
})
