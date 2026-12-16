// @vitest-environment jsdom
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readWorktreeStatus, useProjectActivity } from '../useProjectActivity'
import { shareResumeChecks, useResumeChecks } from '../../stores/useResumeChecks'
import type { Session } from '../../types'

const api = vi.hoisted(() => ({
  gitStatus: vi.fn(),
  resumeHealth: vi.fn(),
  listProviderSubAgents: vi.fn()
}))
vi.mock('../../api/client', () => ({ getApi: () => ({ session: api }) }))

const codex: Session = {
  id: 'a', provider: 'codex', provider_session_id: 'thread', status: 'active',
  project_id: 'p', branch: 'main', worktree_path: '/repo', name: 'Work'
}
const archive: Session = { ...codex, id: 'archive', status: 'archived' }
const launching: Session = { ...codex, id: 'new', provider_session_id: null, resume_status: 'launching' }
const warning = { canResume: false, level: 'warning', reason: 'Unavailable', guidance: [] }
let root: Root
let host: HTMLDivElement

function Activity({ sessions, visible, expanded }: { sessions: Session[]; visible: boolean; expanded: boolean }) {
  const { resumeHealthBySession } = useProjectActivity(sessions, visible, expanded)
  useEffect(() => shareResumeChecks('p', resumeHealthBySession), [resumeHealthBySession])
  return <>{resumeHealthBySession.a?.reason}</>
}
async function render(sessions: Session[], visible = true, expanded = true) {
  await act(async () => root.render(<Activity sessions={sessions} visible={visible} expanded={expanded} />))
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  vi.resetAllMocks()
  api.resumeHealth.mockResolvedValue(warning)
  api.listProviderSubAgents.mockResolvedValue([])
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  useResumeChecks.setState({}, true)
  vi.useRealTimers()
})

it('only polls launching identities and visible pinned sessions', async () => {
  const sessions = [codex, launching, archive]
  await render(sessions, true, false)
  expect(api.resumeHealth.mock.calls).toEqual([['a'], ['new']])
  expect(host.textContent).toBe('Unavailable')
  expect(api.listProviderSubAgents).not.toHaveBeenCalled()
  await render(sessions)
  expect(api.resumeHealth.mock.calls).toEqual([['a'], ['new'], ['archive']])
  expect(api.listProviderSubAgents.mock.calls).toEqual([['a']])
  await act(async () => vi.advanceTimersByTimeAsync(15000))
  expect(api.resumeHealth.mock.calls.slice(3)).toEqual([['new'], ['new'], ['new']])
  expect(api.listProviderSubAgents.mock.calls).toEqual([['a'], ['a']])
  await render(sessions, false)
  await act(async () => vi.advanceTimersByTimeAsync(60000))
  expect(api.resumeHealth).toHaveBeenCalledTimes(6)
  expect(api.listProviderSubAgents).toHaveBeenCalledTimes(2)
  await render(sessions)
  expect(api.resumeHealth).toHaveBeenCalledTimes(7)
  expect(api.listProviderSubAgents).toHaveBeenCalledTimes(3)
  await render([codex, { ...launching, resume_status: 'ready' }, archive])
  await act(async () => vi.advanceTimersByTimeAsync(10000))
  expect(api.resumeHealth).toHaveBeenCalledTimes(8)
})

it('polls launching Antigravity sessions every 5s without polling Codex subagents and stops once ready', async () => {
  const agyLaunching: Session = {
    ...codex,
    id: 'agy-new',
    provider: 'antigravity',
    provider_session_id: null,
    resume_status: 'launching'
  }
  const agyArchived: Session = {
    ...agyLaunching,
    id: 'agy-archived',
    status: 'archived'
  }

  await render([agyLaunching, agyArchived], true, true)
  expect(api.resumeHealth.mock.calls).toEqual([['agy-new'], ['agy-archived']])
  expect(api.listProviderSubAgents).not.toHaveBeenCalled()

  await act(async () => vi.advanceTimersByTimeAsync(15000))
  expect(api.resumeHealth.mock.calls.slice(2)).toEqual([['agy-new'], ['agy-new'], ['agy-new']])
  expect(api.listProviderSubAgents).not.toHaveBeenCalled()

  await render([{ ...agyLaunching, provider_session_id: '11111111-1111-4111-8111-111111111111', resume_status: 'ready' }])
  expect(api.resumeHealth).toHaveBeenCalledTimes(6)
  await act(async () => vi.advanceTimersByTimeAsync(15000))
  expect(api.resumeHealth).toHaveBeenCalledTimes(6)
  expect(api.listProviderSubAgents).not.toHaveBeenCalled()
})

it('reuses an in-flight check across collapse and publishes a warning resolved while hidden', async () => {
  let resolve!: (value: typeof warning) => void
  api.resumeHealth.mockReturnValueOnce(new Promise(done => { resolve = done }))
  await render([codex])
  await render([codex], false)
  await render([codex])
  expect(api.resumeHealth).toHaveBeenCalledTimes(1)
  await render([codex], false)
  await act(async () => resolve(warning))
  await render([codex])
  expect(host.textContent).toBe('Unavailable')
  expect(api.resumeHealth).toHaveBeenCalledTimes(1)
})

it('shares concurrent Git reads by nonempty worktree path and retries after failure', async () => {
  api.gitStatus.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ added: 1 })
  const first = readWorktreeStatus(codex)
  expect(readWorktreeStatus(launching)).toBe(first)
  await expect(first).rejects.toThrow('unavailable')
  expect(await readWorktreeStatus(codex)).toEqual({ added: 1 })
  await Promise.all([codex, launching].map(session => readWorktreeStatus({ ...session, worktree_path: '' })))
  expect(api.gitStatus).toHaveBeenCalledTimes(4)
})

it('combines 80 rows across projects into one desktop call and chunks larger updates', async () => {
  const batch = vi.fn(async (ids: string[]) => ids.map(() => warning))
  Object.assign(api, { resumeHealthBatch: batch })
  try {
    const sessions = Array.from({ length: 240 }, (_, n) => ({ ...codex, provider: 'claude', id: String(n) }))
    await act(async () => root.render(<>
      <Activity sessions={sessions.slice(0, 40)} visible expanded />
      <Activity sessions={sessions.slice(40, 80)} visible expanded />
    </>))
    expect(batch).toHaveBeenCalledTimes(1)
    expect(batch.mock.calls[0][0]).toHaveLength(80)
    expect(api.resumeHealth).not.toHaveBeenCalled()
    await act(async () => root.render(<>
      <Activity sessions={sessions.slice(0, 40)} visible expanded />
      <Activity sessions={sessions.slice(40)} visible expanded />
    </>))
    expect(batch.mock.calls.map(([ids]) => ids.length)).toEqual([80, 128, 32])
  } finally {
    Reflect.deleteProperty(api, 'resumeHealthBatch')
  }
})

it.each([
  { status: 'idle', resume_status: 'degraded' } as const,
  { provider_session_id: 'new-thread' },
  { pid: 4321 }
])('drops a stale Workspace check while hidden without refreshing its neighbors (%o)', async change => {
  const sibling = { ...codex, id: 'b' }
  const ok = { canResume: true, level: 'ok', reason: null, guidance: [] }
  api.resumeHealth.mockResolvedValueOnce(ok)
  await render([codex, sibling])
  expect(useResumeChecks.getState().p).toEqual({ a: ok, b: warning })
  const changed = [{ ...codex, ...change }, sibling]
  await render(changed, false)
  expect(useResumeChecks.getState().p).toEqual({ b: warning })
  expect(api.resumeHealth).toHaveBeenCalledTimes(2)
  await render(changed)
  expect(api.resumeHealth.mock.calls).toEqual([['a'], ['b'], ['a']])
  expect(useResumeChecks.getState().p).toEqual({ a: warning, b: warning })
})
