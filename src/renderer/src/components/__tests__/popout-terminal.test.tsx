// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PopoutApp, PopoutTerminal } from '../../PopoutApp'
import { TerminalView, disposeTerminal } from '../TerminalView'
import { MainContent } from '../MainContent'
import { useUIStore } from '../../stores/useUIStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useAgentStore } from '../../stores/useAgentStore'
import type { Agent, Session } from '../../types'

const mocks = vi.hoisted(() => ({
  instances: [] as any[],
  exit: undefined as undefined | ((code: number) => void),
  unsubscribe: vi.fn(),
  subscribe: vi.fn(),
  syncPanels: vi.fn(),
  getEntities: vi.fn(async (ids: string[]) => ({
    sessions: ids.map(id => ({ id, name: id, status: 'active' })), projects: [], agents: []
  })),
  onFocusPanel: vi.fn((_callback: (id: string) => void) => () => {}),
  onAssignPanel: vi.fn((_callback: (id: string) => void) => () => {}),
  settings: vi.fn(),
  resume: vi.fn(),
  resize: vi.fn(),
  write: vi.fn(),
  emptyAnimation: 'ascii' as 'ascii' | 'particles' | 'off'
}))
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  options: Record<string, any>
  cols = 80
  rows = 24
  loadAddon = vi.fn()
  registerLinkProvider = vi.fn(() => ({ dispose: vi.fn() }))
  element = document.createElement('div')
  open = vi.fn((parent: HTMLElement) => parent.appendChild(this.element))
  write = vi.fn()
  writeln = vi.fn()
  focus = vi.fn(() => { this.element.tabIndex = -1; this.element.focus() })
  dispose = vi.fn()
  onData = vi.fn()
  onSelectionChange = vi.fn()
  attachCustomKeyEventHandler = vi.fn()
  constructor(options: Record<string, any> = {}) {
    this.options = options
    mocks.instances.push(this)
  }
} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit = vi.fn() } }))
vi.mock('../Updates', () => ({ Updates: () => null }))
vi.mock('../OrphanWorkspaceBanner', () => ({ OrphanWorkspaceBanner: () => null }))
vi.mock('../ParticleCanvas', () => ({ ParticleCanvas: () => <canvas className="particle-canvas-stub" /> }))
vi.mock('../../hooks/useAnimationSettings', () => ({
  useAnimationSettings: () => ({
    emptyAnimation: mocks.emptyAnimation,
    particlesEnabled: false,
    particleIntensity: 0.5
  })
}))
vi.mock('../../api/client', () => ({ getApi: () => ({
  settings: { get: mocks.settings },
  session: { resume: mocks.resume },
  popout: {
    notifySessionUpdated: vi.fn(),
    onFocusPanel: mocks.onFocusPanel, onAssignPanel: mocks.onAssignPanel,
    onThemeUpdate: () => () => {}, onSessionUpdated: () => () => {},
    syncPanels: mocks.syncPanels, setSelectionTargetReady: vi.fn(),
    getEntities: mocks.getEntities
  },
  terminal: {
    write: mocks.write,
    resize: mocks.resize,
    onData: mocks.subscribe,
    onExit: (_id: string, callback: (code: number) => void) => {
      mocks.exit = callback
      return mocks.unsubscribe
    }
  }
}) }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.clearAllMocks()
  mocks.instances.length = 0
  mocks.emptyAnimation = 'ascii'
  mocks.settings.mockResolvedValue(undefined)
  mocks.subscribe.mockReturnValue(mocks.unsubscribe)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  disposeTerminal('keyboard-test')
  disposeTerminal('background')
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  useUIStore.setState({ splitRoot: null, focusedPanelId: null, focusModeSessionId: null })
  useAgentStore.setState({ agents: [] })
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([false, true])('returns the same live terminal and its resize handling after Focus Mode (split=%s)', async (split) => {
  const id = 'keyboard-test'
  useSessionStore.setState({
    sessions: [{ id, name: 'Workspace', status: 'active', pid: 42 } as Session],
    activeSessionId: id
  })
  if (split) useUIStore.setState({
    focusedPanelId: 'left',
    splitRoot: { type: 'split', id: 'root', direction: 'horizontal', ratio: 0.5, children: [
      { type: 'leaf', id: 'left', sessionId: id },
      { type: 'leaf', id: 'right', sessionId: null }
    ] }
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: HTMLElement) {
      if (target.classList.contains('terminal-xterm')) {
        this.callback([{ contentRect: { width: 640, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
    }
    disconnect() {}
  })
  await act(async () => root.render(<MainContent />))
  const terminal = mocks.instances[0]
  const pane = host.querySelector('.split-panel')!
  expect(pane.contains(terminal.element)).toBe(true)
  act(() => useUIStore.getState().enterFocusMode(id))
  expect(host.querySelector('.focus-mode-overlay')?.contains(terminal.element)).toBe(true)
  mocks.resize.mockClear()
  act(() => host.querySelector<HTMLButtonElement>('.focus-mode-shell__close')!.click())
  expect(pane.contains(terminal.element)).toBe(true)
  expect(mocks.resize).toHaveBeenCalledExactlyOnceWith(id, 80, 24)
  expect(mocks.instances).toHaveLength(1)
  expect(terminal.open).toHaveBeenCalledOnce()
  expect(mocks.unsubscribe).not.toHaveBeenCalled()
  terminal.onData.mock.calls[0][0]('hello')
  expect(mocks.write).toHaveBeenCalledExactlyOnceWith(id, 'hello')
})

it('releases a background terminal on exit while the current session stays interactive', async () => {
  useSessionStore.setState({ sessions: [
    { id: 'background', type: 'quick-terminal', status: 'active' },
    { id: 'keyboard-test', status: 'active' }
  ] as Session[] })
  await act(async () => root.render(<TerminalView sessionId="background" />))
  const finished = mocks.instances[0]
  const backgroundExit = mocks.exit!
  await act(async () => root.render(<TerminalView sessionId="keyboard-test" />))
  expect(finished.dispose).not.toHaveBeenCalled()
  const beforeExit = Math.floor(Date.now() / 1000)
  act(() => backgroundExit(17))
  expect(useSessionStore.getState().sessions[0].last_exit_code).toBe(17)
  expect(useSessionStore.getState().sessions[0].last_exited_at).toBeGreaterThanOrEqual(beforeExit)
  expect(finished.dispose).toHaveBeenCalledOnce()
  expect(mocks.unsubscribe).toHaveBeenCalledTimes(2)
  expect(mocks.instances[1].dispose).not.toHaveBeenCalled()
  expect(host.querySelector('.terminal-restart-overlay')).toBeNull()
  expect(useSessionStore.getState().sessions.map((session) => session.status)).toEqual(['idle', 'active'])
})

it.each(['main', 'popout'])('sends the initial %s PTY size, skips unchanged cells and resizes on reattachment', async (surface) => {
  let observeSize!: (entries: { contentRect: { width: number; height: number } }[]) => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: typeof observeSize) { observeSize = callback }
    observe() {}
    disconnect() {}
  })
  const report = (width: number, height = 400) => observeSize([{ contentRect: { width, height } }])
  const pane = surface === 'main'
    ? <TerminalView sessionId="keyboard-test" />
    : <PopoutTerminal sessionId="keyboard-test" onExited={() => {}} />
  await act(async () => root.render(pane))
  report(0, 0)
  expect(mocks.resize).not.toHaveBeenCalled()
  report(640)
  report(641)
  report(642)
  expect(mocks.resize.mock.calls).toEqual([['keyboard-test', 80, 24]])
  mocks.instances[0].cols = 81
  report(648)
  expect(mocks.resize).toHaveBeenLastCalledWith('keyboard-test', 81, 24)
  await act(async () => root.render(null))
  report(656)
  expect(mocks.resize).toHaveBeenCalledTimes(2)
  await act(async () => root.render(pane))
  report(648)
  expect(mocks.resize).toHaveBeenCalledTimes(3)
})

it('disposes a background interactive agent without interrupting the visible terminal', async () => {
  useAgentStore.setState({ agents: [{ id: 'background', status: 'active', pid: 8 }] as Agent[] })
  await act(async () => root.render(<TerminalView sessionId="background" pid={8} />))
  const agentExit = mocks.exit!
  await act(async () => root.render(<TerminalView sessionId="keyboard-test" pid={4} />))
  act(() => agentExit(0))
  expect(mocks.instances[0].dispose).toHaveBeenCalledOnce()
  expect(mocks.instances[1].dispose).not.toHaveBeenCalled()
  expect(host.querySelector('.terminal-restart-overlay')).toBeNull()
  expect(useAgentStore.getState().agents[0].status).toBe('idle')
})

it('keeps the live terminal on rejected resume and reattaches when the same session receives a new PID', async () => {
  const session = { id: 'keyboard-test', name: 'Existing', pid: 4, status: 'active' } as Session
  useSessionStore.setState({ sessions: [session] })
  function ActivePanel() {
    const selected = useSessionStore(state => state.sessions[0])
    return <TerminalView sessionId={selected.id} pid={selected.pid} />
  }
  await act(async () => root.render(<ActivePanel />))
  const original = mocks.instances[0]
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.resume.mockRejectedValueOnce(new Error('Conversation is unavailable'))
  await act(async () => useSessionStore.getState().resumeSession(session.id))
  expect(original.dispose).not.toHaveBeenCalled()
  expect(mocks.unsubscribe).not.toHaveBeenCalled()

  mocks.resume.mockResolvedValueOnce({ ...session, pid: 9 })
  await act(async () => useSessionStore.getState().resumeSession(session.id))
  expect(original.dispose).toHaveBeenCalledOnce()
  expect(mocks.unsubscribe).toHaveBeenCalledTimes(2)
  expect(mocks.instances).toHaveLength(2)
  expect(mocks.instances[1].open).toHaveBeenCalledOnce()
})

it.each(['main', 'popout'] as const)('preserves Codex question keys in the %s terminal', async (surface) => {
  await act(async () => root.render(surface === 'main'
    ? <TerminalView sessionId="keyboard-test" />
    : <PopoutTerminal sessionId="keyboard-test" onExited={() => {}} />))
  const terminal = mocks.instances[0]
  const handler = terminal.attachCustomKeyEventHandler.mock.calls[0][0]
  const onData = terminal.onData.mock.calls[0][0]
  const keys: Array<[string, KeyboardEventInit, string]> = [
    ['ArrowLeft', { shiftKey: true }, '\x1b[1;2D'],
    ['ArrowRight', { shiftKey: true }, '\x1b[1;2C'],
    ['ArrowUp', { altKey: true }, '\x1b[1;3A'],
    ['ArrowDown', { altKey: true }, '\x1b[1;3B'],
    ['Tab', {}, '\t'],
    ['Tab', { shiftKey: true }, '\x1b[Z'],
    ['ArrowUp', {}, '\x1b[A'],
    ['ArrowDown', {}, '\x1b[B'],
    ['Enter', {}, '\r'],
    ['Escape', {}, '\x1b']
  ]
  for (const [key, modifiers, data] of keys) {
    for (const type of ['keydown', 'keyup']) {
      const event = new KeyboardEvent(type, { key, ...modifiers, cancelable: true })
      expect(handler(event), `${type}: ${key}`).toBe(true)
      expect(event.defaultPrevented).toBe(false)
    }
    // xterm's encoded input must reach the session's PTY unchanged.
    onData(data)
    expect(mocks.write).toHaveBeenLastCalledWith('keyboard-test', data)
  }
  expect(mocks.write).toHaveBeenCalledTimes(keys.length)
  if (surface === 'main') {
    const navigation = new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, altKey: true })
    expect(handler(navigation)).toBe(false)
    expect(navigation.defaultPrevented).toBe(false) // window shortcut owns it
    expect(handler(new KeyboardEvent('keydown', {
      key: 'ArrowDown', ctrlKey: true, altKey: true, shiftKey: true
    }))).toBe(true)
  }
})

it.each(['main', 'popout'] as const)(
  'handles Shift+Enter multiline across all AI providers and standalone agents in %s terminal without leaking CR',
  async (surface) => {
    const providers = ['claude', 'antigravity', 'gemini', 'codex', 'opencode', 'copilot'] as const
    for (const provider of [...providers, undefined]) {
      mocks.write.mockClear()
      mocks.instances.length = 0
      const id = 'keyboard-test'
      const isAgent = provider === undefined

      if (surface === 'main') {
        disposeTerminal(id)
        if (isAgent) {
          useSessionStore.setState({ sessions: [] })
          useAgentStore.setState({ agents: [{ id, name: 'Agent', status: 'active' } as Agent] })
        } else {
          useAgentStore.setState({ agents: [] })
          useSessionStore.setState({
            sessions: [{ id, name: provider, type: 'session', provider, status: 'active' } as Session]
          })
        }
        await act(async () => root.render(<TerminalView sessionId={id} />))
      } else {
        await act(async () => root.render(
          <PopoutTerminal sessionId={id} sessionType={isAgent ? undefined : 'session'} onExited={() => {}} />
        ))
      }

      const terminal = mocks.instances[0]
      const handler = terminal.attachCustomKeyEventHandler.mock.calls[0][0]

      const down = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, cancelable: true })
      const downStop = vi.spyOn(down, 'stopPropagation')
      expect(handler(down), `${surface}/${provider ?? 'agent'} keydown`).toBe(false)
      expect(down.defaultPrevented).toBe(true)
      expect(downStop).toHaveBeenCalledOnce()
      expect(mocks.write).toHaveBeenCalledExactlyOnceWith(id, '\x1b\r')

      const press = new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', shiftKey: true, cancelable: true })
      const pressStop = vi.spyOn(press, 'stopPropagation')
      expect(handler(press), `${surface}/${provider ?? 'agent'} keypress`).toBe(false)
      expect(press.defaultPrevented).toBe(true)
      expect(pressStop).toHaveBeenCalledOnce()
      expect(mocks.write).toHaveBeenCalledOnce()

      const up = new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', shiftKey: true, cancelable: true })
      expect(handler(up), `${surface}/${provider ?? 'agent'} keyup`).toBe(true)
      expect(up.defaultPrevented).toBe(false)
      expect(mocks.write).toHaveBeenCalledOnce()

      await act(async () => root.render(null))
    }
  }
)

it.each(['main', 'popout'] as const)(
  'leaves Shift+Enter untouched for quick-terminal sessions in %s terminal',
  async (surface) => {
    const id = 'keyboard-test'
    if (surface === 'main') {
      useSessionStore.setState({
        sessions: [{ id, name: 'Shell', type: 'quick-terminal', status: 'active' } as Session]
      })
      await act(async () => root.render(<TerminalView sessionId={id} />))
    } else {
      await act(async () => root.render(
        <PopoutTerminal sessionId={id} sessionType="quick-terminal" onExited={() => {}} />
      ))
    }

    const terminal = mocks.instances[0]
    const handler = terminal.attachCustomKeyEventHandler.mock.calls[0][0]
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const event = new KeyboardEvent(type, { key: 'Enter', code: 'Enter', shiftKey: true, cancelable: true })
      expect(handler(event), `${surface} ${type}`).toBe(true)
      expect(event.defaultPrevented).toBe(false)
    }
    expect(mocks.write).not.toHaveBeenCalled()
  }
)

it('updates PopoutTerminal Shift+Enter eligibility when sessionType arrives without recreating the terminal', async () => {
  await act(async () => root.render(<PopoutTerminal sessionId="keyboard-test" onExited={() => {}} />))
  const terminal = mocks.instances[0]
  const handler = terminal.attachCustomKeyEventHandler.mock.calls[0][0]

  await act(async () => root.render(
    <PopoutTerminal sessionId="keyboard-test" sessionType="quick-terminal" onExited={() => {}} />
  ))
  expect(mocks.instances).toHaveLength(1)
  expect(terminal.dispose).not.toHaveBeenCalled()

  const down = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, cancelable: true })
  expect(handler(down)).toBe(true)
  expect(down.defaultPrevented).toBe(false)
  expect(mocks.write).not.toHaveBeenCalled()
})

it('shows direct checkout badge and tooltip in popout header when session matches project path', async () => {
  const original = window.location.href
  window.history.replaceState(null, '', '?popout=terminal:direct-s&windowId=w')
  mocks.getEntities.mockResolvedValueOnce({
    projects: [{ id: 'p1', name: 'flow-budget', path: 'C:\\Users\\joe\\dev\\flow-budget' }],
    sessions: [
      {
        id: 'direct-s',
        project_id: 'p1',
        name: 'testing',
        branch: 'codex/onboarding-pilot',
        worktree_path: 'c:/users/joe/dev/flow-budget/',
        status: 'active',
        type: 'session'
      }
    ],
    agents: []
  } as any)
  try {
    await act(async () => root.render(<PopoutApp />))
    const badge = host.querySelector('.split-panel-name .tree-meta-badge')
    const branch = host.querySelector('.split-panel-branch')
    expect(badge?.textContent).toBe('direct')
    expect(badge?.getAttribute('title')).toBe('Main repository checkout on codex/onboarding-pilot — not a separate worktree')
    expect(branch?.getAttribute('title')).toBe(
      'Main repository checkout on codex/onboarding-pilot — not a separate worktree'
    )
    expect(badge!.compareDocumentPosition(branch!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  } finally {
    window.history.replaceState(null, '', original)
  }
})

it('omits direct badge in popout header for a separate worktree', async () => {
  const original = window.location.href
  window.history.replaceState(null, '', '?popout=terminal:wt-s&windowId=w')
  mocks.getEntities.mockResolvedValueOnce({
    projects: [{ id: 'p1', name: 'flow-budget', path: 'C:\\Users\\joe\\dev\\flow-budget' }],
    sessions: [
      {
        id: 'wt-s',
        project_id: 'p1',
        name: 'feature',
        branch: 'feat/worktree',
        worktree_path: 'C:\\Users\\joe\\.sorcerer\\worktrees\\flow-budget\\feat',
        status: 'active',
        type: 'session'
      }
    ],
    agents: []
  } as any)
  try {
    await act(async () => root.render(<PopoutApp />))
    expect(host.querySelector('.split-panel-name .tree-meta-badge')).toBeNull()
    expect(host.querySelector('.split-panel-branch')?.getAttribute('title')).toBeNull()
  } finally {
    window.history.replaceState(null, '', original)
  }
})

async function choosePanelAction(index: number, label: string) {
  act(() => host.querySelectorAll<HTMLButtonElement>('[aria-label="Panel actions"]')[index].click())
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === label)!
  await act(async () => item.click())
}

it('balances a popout without refetching sessions, resyncing ownership or restarting terminals', async () => {
  const original = window.location.href
  window.history.replaceState(null, '', '?popout=terminal:a&windowId=w')
  try {
    await act(async () => root.render(<PopoutApp />))
    await choosePanelAction(0, 'Split Right')
    await act(async () => mocks.onAssignPanel.mock.lastCall![0]('b'))
    await choosePanelAction(1, 'Split Right')
    await act(async () => mocks.onAssignPanel.mock.lastCall![0]('c'))
    const columns = host.querySelectorAll<HTMLElement>('[role="separator"]')
    expect(columns).toHaveLength(2)
    expect(columns[0].getAttribute('aria-valuenow')).toBe('33')
    expect(columns[1].getAttribute('aria-valuenow')).toBe('50')
    const terminals = [...host.querySelectorAll('.popout-terminal')]
    expect(terminals).toHaveLength(3)
    mocks.getEntities.mockClear()
    mocks.syncPanels.mockClear()
    mocks.subscribe.mockClear()
    act(() => {
      columns[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(columns[0].getAttribute('aria-valuenow')).toBe('35')
    await choosePanelAction(1, 'Balance Layout')
    expect(columns[0].getAttribute('aria-valuenow')).toBe('33')
    expect(columns[1].getAttribute('aria-valuenow')).toBe('50')
    expect(mocks.getEntities).not.toHaveBeenCalled()
    expect(mocks.syncPanels).not.toHaveBeenCalled()
    expect(mocks.subscribe).not.toHaveBeenCalled()
    terminals.forEach((element, i) => expect(host.querySelectorAll('.popout-terminal')[i]).toBe(element))
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.split-panel-close')[1].click())
    expect(host.querySelector('[role="separator"]')?.getAttribute('aria-valuenow')).toBe('50')
    expect(mocks.syncPanels).toHaveBeenCalledWith('w', ['a', 'c'])
  } finally {
    window.history.replaceState(null, '', original)
  }
})

it('targets the requested popout terminal on repeated jumps and while a different pane is maximized', async () => {
  const original = window.location.href
  window.history.replaceState(null, '', '?popout=terminal:a&windowId=w')
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  const jump = async (id: string) => {
    await act(async () => mocks.onFocusPanel.mock.lastCall![0](id))
    const focused = host.querySelector('.split-panel--focused')!
    expect(focused.querySelector('.split-panel-name')?.textContent).toContain(id)
    expect(focused.querySelector('.popout-terminal')?.contains(document.activeElement)).toBe(true)
  }
  try {
    await act(async () => root.render(<PopoutApp />))
    await choosePanelAction(0, 'Split Right')
    await act(async () => mocks.onAssignPanel.mock.lastCall![0]('b'))
    await jump('a')
    ;(document.activeElement as HTMLElement).blur()
    await jump('a')
    await choosePanelAction(0, 'Maximize')
    await jump('b')
    expect(host.querySelectorAll('.split-panel')).toHaveLength(1)
  } finally {
    window.history.replaceState(null, '', original)
  }
})

it('keeps the terminal and subscriptions across metadata renders and uses the latest exit handler', async () => {
  const first = vi.fn()
  const latest = vi.fn()
  await act(async () => root.render(<PopoutTerminal sessionId="one" onExited={first} />))
  const terminal = mocks.instances[0]
  for (let i = 0; i < 5; i++) {
    await act(async () => root.render(<PopoutTerminal sessionId="one" onExited={() => latest()} />))
  }
  expect(mocks.instances).toHaveLength(1)
  expect(terminal.dispose).not.toHaveBeenCalled()
  expect(mocks.unsubscribe).not.toHaveBeenCalled()
  expect(mocks.subscribe).toHaveBeenCalledTimes(1)
  act(() => mocks.exit!(0))
  expect(first).not.toHaveBeenCalled()
  expect(latest).toHaveBeenCalledOnce()
  await act(async () => root.render(<PopoutTerminal sessionId="two" onExited={latest} />))
  expect(terminal.dispose).toHaveBeenCalledOnce()
  expect(mocks.unsubscribe).toHaveBeenCalledTimes(2)
  expect(mocks.instances).toHaveLength(2)
})

it('refits a popout on live font changes and ignores an older settings read', async () => {
  let resolveSettings!: (value: string) => void
  mocks.settings.mockReturnValueOnce(new Promise<string>(resolve => { resolveSettings = resolve }))
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe() {
      this.callback([{ contentRect: { width: 640, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    disconnect() {}
  })
  const changeSize = (detail: number) => window.dispatchEvent(new CustomEvent('sorcerer:fontSizeChange', { detail }))
  await act(async () => root.render(<PopoutTerminal sessionId="one" onExited={() => {}} />))
  const terminal = mocks.instances[0]
  terminal.cols = 60
  changeSize(18)
  await act(async () => resolveSettings('12'))
  expect(terminal.options.fontSize).toBe(18)
  expect(mocks.resize.mock.calls).toEqual([['one', 80, 24], ['one', 60, 24]])
  expect(mocks.subscribe).toHaveBeenCalledOnce()
  act(() => root.render(null))
  changeSize(13)
  expect(terminal.options.fontSize).toBe(18)
})

it('ignores initialization results arriving after unmount', async () => {
  let resolveSettings!: (value: string) => void
  mocks.settings.mockReturnValue(new Promise<string>(resolve => { resolveSettings = resolve }))
  await act(async () => root.render(<PopoutTerminal sessionId="one" onExited={() => {}} />))
  const terminal = mocks.instances[0]
  act(() => root.render(null))
  await act(async () => resolveSettings('18'))
  expect(terminal.write).not.toHaveBeenCalled()
  expect(terminal.options.fontSize).toBe(13)
  expect(mocks.resize).not.toHaveBeenCalled()
  expect(cancelAnimationFrame).toHaveBeenCalled()
})

it.each(['main', 'popout'] as const)('wires custom linkHandler and plain-text link provider in %s terminal', async (surface) => {
  await act(async () => root.render(surface === 'main'
    ? <TerminalView sessionId="keyboard-test" />
    : <PopoutTerminal sessionId="keyboard-test" onExited={() => {}} />))

  const terminal = mocks.instances[0]
  expect(terminal.options.linkHandler).toBeDefined()
  expect(terminal.options.linkHandler.allowNonHttpProtocols).toBe(false)
  expect(typeof terminal.options.linkHandler.activate).toBe('function')
  expect(terminal.registerLinkProvider).toHaveBeenCalledOnce()

  // Bare click must NOT open confirmation dialog.
  useUIStore.setState({ pendingExternalLink: null })
  const bare = new MouseEvent('click', { ctrlKey: false, metaKey: false, cancelable: true })
  terminal.options.linkHandler.activate(bare, 'https://example.com', { start: { x: 1, y: 1 }, end: { x: 19, y: 1 } })
  expect(useUIStore.getState().pendingExternalLink).toBeNull()

  // Ctrl+Click queues the URL in the native confirmation dialog.
  const previousPlatform = document.documentElement.dataset.platform
  document.documentElement.dataset.platform = 'win32'
  try {
    const ctrl = new MouseEvent('click', { ctrlKey: true, metaKey: false, cancelable: true })
    terminal.options.linkHandler.activate(ctrl, 'https://example.com', { start: { x: 1, y: 1 }, end: { x: 19, y: 1 } })
    expect(ctrl.defaultPrevented).toBe(true)
    expect(useUIStore.getState().pendingExternalLink).toBe('https://example.com')
  } finally {
    useUIStore.setState({ pendingExternalLink: null })
    if (previousPlatform === undefined) delete document.documentElement.dataset.platform
    else document.documentElement.dataset.platform = previousPlatform
  }
})

it('renders empty split panel animation matching emptyAnimation and accessible close button in PopoutApp', async () => {
  const original = window.location.href
  window.history.replaceState(null, '', '?popout=terminal:a&windowId=w')
  try {
    mocks.emptyAnimation = 'ascii'
    await act(async () => root.render(<PopoutApp />))
    const closeBtn = host.querySelector<HTMLButtonElement>('.split-panel-close')!
    expect(closeBtn.getAttribute('type')).toBe('button')
    expect(closeBtn.getAttribute('aria-label')).toBe('Close panel')
    expect(closeBtn.getAttribute('title')).toBe('Close panel')

    await choosePanelAction(0, 'Split Right')
    const emptyPanel = host.querySelector('.terminal-placeholder.terminal-placeholder--empty')!
    expect(emptyPanel.querySelector('pre.ascii-bolt.ascii-bolt--panel')).toBeTruthy()
    expect(emptyPanel.querySelector('.empty-mark--panel')).toBeNull()
    expect(emptyPanel.textContent).toContain('Click a session or notes entry in the sidebar to open it here')

    mocks.emptyAnimation = 'particles'
    await act(async () => root.render(<PopoutApp key="particles" />))
    await choosePanelAction(0, 'Split Right')
    const particlePanel = host.querySelector('.terminal-placeholder.terminal-placeholder--empty')!
    expect(particlePanel.querySelector('canvas.particle-canvas-stub')).toBeTruthy()
    expect(particlePanel.querySelector('.empty-mark.empty-mark--panel')).toBeTruthy()
    expect(particlePanel.querySelector('pre.ascii-bolt')).toBeNull()

    mocks.emptyAnimation = 'off'
    await act(async () => root.render(<PopoutApp key="off" />))
    await choosePanelAction(0, 'Split Right')
    const offPanel = host.querySelector('.terminal-placeholder.terminal-placeholder--empty')!
    expect(offPanel.querySelector('.empty-mark.empty-mark--panel')).toBeTruthy()
    expect(offPanel.querySelector('pre.ascii-bolt')).toBeNull()
    expect(offPanel.querySelector('canvas')).toBeNull()
  } finally {
    window.history.replaceState(null, '', original)
  }
})
