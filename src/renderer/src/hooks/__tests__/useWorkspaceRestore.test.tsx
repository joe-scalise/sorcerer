// @vitest-environment jsdom
import { act, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceRestore } from '../useWorkspaceRestore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useUIStore } from '../../stores/useUIStore'

const api = vi.hoisted(() => ({
  session: { list: vi.fn() },
  popout: { open: vi.fn() }
}))
vi.mock('../../api/client', () => ({ getApi: () => api }))
vi.mock('../../components/TerminalView', () => ({ disposeTerminal: vi.fn() }))

function Workspace() {
  const { status, retry } = useWorkspaceRestore()
  return <button onClick={retry}>{status}</button>
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  root = createRoot(host)
  useSessionStore.setState({ sessions: [], activeSessionId: 'one' })
  useUIStore.setState({
    splitRoot: { type: 'leaf', id: 'first', sessionId: 'one' },
    focusedPanelId: 'first',
    maximizedPanelId: null,
    poppedOutSessionIds: new Set(['one', 'two'])
  })
  api.session.list.mockResolvedValue([{ id: 'one', name: 'First' }, { id: 'two', name: 'Second' }])
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps the main workspace available during popout restore and opens each saved window once', async () => {
  let finishFirst!: () => void
  api.popout.open.mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirst = resolve }))
  await act(async () => root.render(<StrictMode><Workspace /></StrictMode>))
  expect(api.session.list).toHaveBeenCalledTimes(1)
  expect(host.textContent).toBe('ready')
  await act(async () => vi.advanceTimersByTimeAsync(1500))
  expect(api.popout.open).toHaveBeenCalledWith('terminal', 'one', 'First')
  useSessionStore.getState().updateSessionInStore('two', { name: 'Renamed' })
  await act(async () => root.render(<StrictMode><Workspace /></StrictMode>))
  await act(async () => { finishFirst() })
  await act(async () => vi.advanceTimersByTimeAsync(1200))
  expect(api.popout.open).toHaveBeenCalledTimes(2)
  expect(api.popout.open).toHaveBeenLastCalledWith('terminal', 'two', 'Renamed')
})

it('keeps a destination for a new session when the previously focused pane vanished', async () => {
  useUIStore.setState({
    splitRoot: { type: 'split', id: 'pair', direction: 'horizontal', ratio: 0.5, children: [
      { type: 'leaf', id: 'lost', sessionId: 'missing' },
      { type: 'leaf', id: 'remaining', sessionId: 'one' }
    ] },
    focusedPanelId: 'lost', maximizedPanelId: 'lost', poppedOutSessionIds: new Set()
  })
  await act(async () => root.render(<Workspace />))
  expect(useUIStore.getState()).toMatchObject({ focusedPanelId: 'remaining', maximizedPanelId: null })
  useSessionStore.getState().setActiveSession('two')
  expect(useUIStore.getState().splitRoot).toMatchObject({ id: 'remaining', sessionId: 'two' })
})

it('preserves saved panels after an inventory failure and restores them on retry', async () => {
  api.session.list.mockRejectedValueOnce(new Error('offline'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await act(async () => root.render(<Workspace />))
  expect(host.textContent).toBe('failed')
  expect(useUIStore.getState().splitRoot).toMatchObject({ sessionId: 'one' })
  expect(useUIStore.getState().poppedOutSessionIds.size).toBe(2)
  await act(async () => host.querySelector('button')!.click())
  expect(host.textContent).toBe('ready')
  expect(useSessionStore.getState().activeSessionId).toBe('one')
  useUIStore.getState().removePoppedOut('two')
  await act(async () => vi.advanceTimersByTimeAsync(3000))
  expect(api.popout.open).toHaveBeenCalledTimes(1)
})
