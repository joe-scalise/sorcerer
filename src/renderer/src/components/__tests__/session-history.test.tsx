// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HISTORY_KEY, VISIT_LIMIT, readHistory, useRecordVisit, useSessionHistory } from '../../stores/useSessionHistory'
import type { Session } from '../../types'

let root: Root
function Viewer({ session }: { session?: Session }) {
  useRecordVisit(session)
  return null
}

const history = useSessionHistory.getState
const visit = (id: string, overrides: Partial<Session> = {}) => act(() => root.render(
  <Viewer session={{ id, name: 'private title', project_id: 'p', branch: 'private branch', worktree_path: '/private',
    status: 'idle', last_output_tail: 'private transcript', provider_session_id: 'private conversation', ...overrides }} />
))

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  localStorage.clear()
  useSessionHistory.setState(useSessionHistory.getInitialState())
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
  vi.restoreAllMocks()
})

it('skips automatic restore, re-renders, helper terminals and non-project sessions', () => {
  visit('restored')
  visit('a')
  visit('a', { status: 'active' })
  visit('helper', { type: 'quick-terminal', parent_session_id: 'a' })
  visit('agent', { agentId: 'agent' })
  visit('old', { status: 'archived' })
  visit('deleted', { status: 'deleted' })
  visit('b')
  visit('a')
  expect(history().visits.map(v => v.id)).toEqual(['a', 'b', 'a'])
  expect(Object.keys(history().visits[0]).sort()).toEqual(['at', 'id'])
  expect(localStorage.getItem(HISTORY_KEY)).not.toContain('private')
  expect(readHistory().visits).toEqual(history().visits)
})

it('bounds local visits, forgets removed sessions and remembers a pause through a clear', () => {
  for (let i = 0; i <= VISIT_LIMIT; i++) history().record('s' + i)
  expect(readHistory().visits).toHaveLength(VISIT_LIMIT)
  expect(history().visits.some(v => v.id === 's0')).toBe(false)
  history().forget(new Set(['s1', 's2']))
  expect(readHistory().visits).toHaveLength(VISIT_LIMIT - 2)
  history().setRecording(false)
  history().clear()
  history().record('a')
  expect(readHistory()).toEqual({ recording: false, visits: [] })
  history().setRecording(true)
  history().record('b')
  expect(readHistory().visits.map(v => v.id)).toEqual(['b'])
})

it('ignores malformed history, strips extra fields and keeps working when storage is unavailable', () => {
  localStorage.setItem(HISTORY_KEY, '{')
  expect(readHistory().visits).toEqual([])
  localStorage.setItem(HISTORY_KEY, JSON.stringify({ visits: [
    null, { id: 'bad', at: 'date' }, { id: 'bad2', at: 1e25 }, { id: 'valid', at: 1042, name: 'secret' }
  ] }))
  expect(readHistory().visits).toEqual([{ id: 'valid', at: 1042 }])
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable') })
  history().record('memory')
  expect(history().visits[0].id).toBe('memory')
  expect(history().storageFailed).toBe(true)
})
