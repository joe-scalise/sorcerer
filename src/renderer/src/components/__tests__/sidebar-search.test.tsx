// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActionBar } from '../ActionBar'
import { useUIStore } from '../../stores/useUIStore'
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts'

const mocks = vi.hoisted(() => ({ deleteSession: vi.fn() }))
vi.mock('../../features', () => ({ getFeatures: () => ({ standaloneAgents: false }) }))
const api = vi.hoisted(() => ({ assign: vi.fn().mockResolvedValue(false), open: vi.fn().mockResolvedValue({}) }))
vi.mock('../../api/client', () => ({ getApi: () => ({
  popout: { assignToSelectionTarget: api.assign, open: api.open },
  settings: { get: vi.fn().mockResolvedValue(undefined) },
  terminal: { onData: () => vi.fn(), onExit: () => vi.fn() }
}) }))
import { useSessionStore } from '../../stores/useSessionStore'
import { useProjectStore } from '../../stores/useProjectStore'
import type { Session } from '../../types'
import { TerminalView, disposeTerminal } from '../TerminalView'

vi.mock('@xterm/xterm', () => ({ Terminal: class {
  element = document.createElement('textarea')
  open(parent: HTMLElement) {
    this.element.className = 'xterm'
    parent.appendChild(this.element)
  }
  focus() { this.element.focus() }
  dispose = vi.fn()
  loadAddon = vi.fn()
  onData = vi.fn()
  onSelectionChange = vi.fn()
  attachCustomKeyEventHandler = vi.fn()
} }))

let host: HTMLDivElement
let root: Root
function Header() {
  useKeyboardShortcuts()
  const { sidebarHidden, sidebarCollapsed } = useUIStore()
  if (sidebarHidden) return null
  return <ActionBar collapsed={sidebarCollapsed} />
}
function key(target: HTMLElement, key: string, ctrlKey = false) {
  act(() => target.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true })))
}
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  useUIStore.setState({ ...useUIStore.getInitialState() })
  useProjectStore.setState({ projects: [{ id: 'p', name: 'Library', path: '/tmp/library', group_id: 'g' }], groups: [] })
  useSessionStore.setState({ activeSessionId: null, deleteSession: mocks.deleteSession, sessions: [
    { id: 'a', name: 'Alpha', branch: 'fix/watch', provider: 'codex', model: 'astra', project_id: 'p', status: 'active' },
    { id: 'b', name: 'Beta', branch: 'fix/other', project_id: 'p', status: 'idle' },
    { id: 'c', name: 'Gamma', branch: 'old', project_id: 'p', status: 'archived' },
    { id: 'd', name: 'Deleted', branch: 'fix/watch', project_id: 'p', status: 'deleted' },
  ] as Session[] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<Header />))
})
afterEach(() => {
  act(() => root.unmount())
  disposeTerminal('a')
  vi.unstubAllGlobals()
  host.remove()
})

describe('sidebar search', () => {
  it('starts compact and reveals a focused field from the search action', () => {
    expect(host.querySelector('input')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[aria-label^="Quick switch"]')!.click())
    expect(document.activeElement).toBe(host.querySelector('input'))
    expect(host.querySelector('.sidebar-search-toggle')).toBeNull()
    expect(host.querySelector('[role="combobox"]')?.getAttribute('aria-expanded')).toBe('false')
  })

  it.each(['collapsed', 'hidden'])('Ctrl+K reveals and focuses search from a %s sidebar', (mode) => {
    act(() => useUIStore.setState({ sidebarCollapsed: true, sidebarHidden: mode === 'hidden' }))
    key(document.body, 'k', true)
    expect(useUIStore.getState().sidebarHidden).toBe(false)
    expect(useUIStore.getState().sidebarCollapsed).toBe(false)
    expect(host.querySelector('input')).not.toBeNull()
    expect(document.activeElement).toBe(host.querySelector('input'))
  })

  it('refocuses an already open search and preserves its query', () => {
    act(() => useUIStore.getState().setSearchQuery('work'))
    host.querySelector<HTMLButtonElement>('[aria-label="New session"]')!.focus()
    key(document.body, 'k', true)
    expect(document.activeElement).toBe(host.querySelector('input'))
    expect(host.querySelector('input')?.value).toBe('work')
  })

  it('Escape clears first, then dismisses and restores focus without closing a session', () => {
    act(() => useUIStore.getState().setSearchQuery('work'))
    const clear = host.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!
    clear.focus()
    key(clear, 'Escape')
    expect(host.querySelector('input')?.value).toBe('')
    expect(document.activeElement).toBe(host.querySelector('input'))
    key(host.querySelector('input')!, 'Escape')
    expect(host.querySelector('input')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('.sidebar-search-toggle'))
    expect(mocks.deleteSession).not.toHaveBeenCalled()
  })

  it('keeps an active filter apparent after collapsing and reopens it on search', () => {
    act(() => useUIStore.getState().setSearchQuery('work'))
    act(() => useUIStore.getState().toggleSidebarCollapse())
    const search = host.querySelector<HTMLButtonElement>('[aria-label="Search (filter active)"]')!
    expect(search).not.toBeNull()
    act(() => search.click())
    expect(host.querySelector('input')?.value).toBe('work')
    expect(document.activeElement).toBe(host.querySelector('input'))
  })

  it('clears and closes from the field buttons', () => {
    act(() => useUIStore.getState().setSearchQuery('work'))
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Clear search"]')!.click())
    expect(host.querySelector('input')?.value).toBe('')
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Close search"]')!.click())
    expect(host.querySelector('input')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('.sidebar-search-toggle'))
  })
})

describe('workspace switcher', () => {
  const search = (query: string) => act(() => useUIStore.getState().setSearchQuery(query))
  const input = () => host.querySelector<HTMLInputElement>('[role=combobox]')!
  const options = () => Array.from(host.querySelectorAll<HTMLElement>('[role=option]'))
  const enter = async () => act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  it('opens a matching group without activating, expanding or launching its sessions', async () => {
    act(() => useProjectStore.setState({ groups: [{ id: 'g', name: 'Client work', sort_order: 0 }] }))
    search('CLIENT work')
    expect(options()[0].textContent).toContain('Open in Workspace')
    expect(options().at(-1)?.textContent).toContain('archived')
    expect(host.textContent).not.toContain('Deleted')
    await enter()
    expect(useUIStore.getState().workspaceTarget).toEqual({ groupId: 'g' })
    expect(useUIStore.getState().expandedGroups.size).toBe(0)
    expect(useUIStore.getState().searchOpen).toBe(false)
    expect(useSessionStore.getState().activeSessionId).toBeNull()
    expect(api.assign).not.toHaveBeenCalled()
  })

  it('combines group terms with project, branch and provider, following renames and moves', () => {
    act(() => useProjectStore.setState({ groups: [{ id: 'g', name: 'Client work', sort_order: 0 }] }))
    search('client library CODex watch')
    expect(options()).toHaveLength(1)
    expect(options()[0].textContent).toContain('Client work')
    act(() => useProjectStore.setState({ groups: [{ id: 'g', name: 'External', sort_order: 0 }] }))
    expect(options()).toHaveLength(0)
    search('external beta')
    expect(options()).toHaveLength(1)
    act(() => useProjectStore.setState({ projects: [{ id: 'p', name: 'Library', path: '/tmp/library' }] }))
    expect(options()).toHaveLength(0)
  })

  it('finds a specific session across fields without showing siblings or deleted sessions', () => {
    search('library CODex fix/ astra')
    expect(options()).toHaveLength(1)
    expect(options()[0].textContent).toContain('Alpha')
    expect(options()[0].id).toBe(input().getAttribute('aria-activedescendant'))
    expect(api.assign).not.toHaveBeenCalled()
    search('missing')
    expect(host.querySelector('[role=status]')?.textContent).toBe('No matches')
    expect(input().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('announces just the result count and keeps keyboard instructions available separately', () => {
    search('running')
    expect(options()[0].textContent).toContain('Running')
    expect(host.querySelector('[role=status]')?.textContent).toBe('1 match')
    const help = document.getElementById(input().getAttribute('aria-describedby')!)
    expect(help?.textContent).toContain('Enter to open')
  })

  it('leaves IME navigation, confirmation and dismissal to the input method', () => {
    search('fix')
    const initial = input().getAttribute('aria-activedescendant')
    for (const key of ['ArrowDown', 'Enter', 'Escape']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing: true })
      act(() => input().dispatchEvent(event))
      expect(event.defaultPrevented).toBe(false)
    }
    expect(input().value).toBe('fix')
    expect(input().getAttribute('aria-activedescendant')).toBe(initial)
    expect(api.assign).not.toHaveBeenCalled()
  })

  it('moves with arrow keys and opens the selected session while preserving expansion state', async () => {
    search('fix/')
    expect(options()).toHaveLength(2)
    key(input(), 'ArrowDown')
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[1].id)
    key(input(), 'ArrowDown')
    expect(input().getAttribute('aria-activedescendant')).toBe(options()[0].id)
    key(input(), 'ArrowUp')
    await enter()
    expect(useSessionStore.getState().activeSessionId).toBe('b')
    expect(useUIStore.getState().searchOpen).toBe(false)
    expect(useUIStore.getState().expandedProjects.size).toBe(0)
    expect(api.assign).toHaveBeenCalledExactlyOnceWith('b')
  })

  it('offers project navigation and keeps archived sessions discoverable', () => {
    search('Library')
    expect(options().at(-1)?.textContent).toContain('archived')
    act(() => options().find(el => el.textContent?.includes('Show project'))!.click())
    expect(useUIStore.getState().expandedGroups.has('g')).toBe(true)
    expect(useUIStore.getState().expandedProjects.has('p')).toBe(true)
    expect(api.assign).not.toHaveBeenCalled()
  })

  it('focuses an existing popout and honors a pending popout assignment', async () => {
    act(() => useUIStore.setState({ poppedOutSessionIds: new Set(['a']) }))
    search('Alpha')
    await enter()
    expect(api.open).toHaveBeenCalledWith('terminal', 'a', 'Alpha')
    expect(api.assign).not.toHaveBeenCalled()
    api.assign.mockResolvedValueOnce(true)
    search('Beta')
    await enter()
    expect(useSessionStore.getState().activeSessionId).toBeNull()
  })

  it('focuses a matching pane even if another empty pane is maximized', async () => {
    act(() => useUIStore.setState({
      splitRoot: { type: 'split', id: 's', direction: 'horizontal', ratio: 0.5, children: [
        { type: 'leaf', id: 'left', sessionId: null },
        { type: 'leaf', id: 'right', sessionId: 'a' }
      ] }, focusedPanelId: 'left', maximizedPanelId: 'left'
    }))
    const original = useUIStore.getState().splitRoot
    search('alpha')
    await enter()
    expect(useUIStore.getState().splitRoot).toBe(original)
    expect(useUIStore.getState().focusedPanelId).toBe('right')
    expect(useUIStore.getState().maximizedPanelId).toBe('right')
  })

  it('exits Focus Mode and keeps Ctrl+K focus after the terminal reattaches', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const paint = () => act(() => { frames.splice(0).forEach(frame => frame(0)) })
    function Workspace() {
      const focused = useUIStore(s => s.focusModeSessionId)
      return <>
        <Header />
        <TerminalView sessionId="a" isFocused />
        {focused && <TerminalView sessionId={focused} isFocused isFocusOverlay />}
      </>
    }
    act(() => {
      useUIStore.getState().enterFocusMode('a')
      root.render(<Workspace />)
    })
    paint()
    const terminal = host.querySelector<HTMLTextAreaElement>('.xterm')!
    expect(document.activeElement).toBe(terminal)
    key(terminal, 'k', true)
    expect(useUIStore.getState().focusModeSessionId).toBeNull()
    expect(host.querySelector('.xterm')).toBe(terminal)
    paint()
    expect(document.activeElement).toBe(input())
  })

  it('intercepts Ctrl+K before focused xterm can consume it', () => {
    const terminal = document.createElement('textarea')
    terminal.className = 'xterm'
    const consume = vi.fn()
    terminal.addEventListener('keydown', consume)
    host.append(terminal)
    key(terminal, 'k', true)
    expect(document.activeElement).toBe(input())
    expect(consume).not.toHaveBeenCalled()
  })

  it.each([['n', 'new-session'], ['p', 'add-project']])('opens Ctrl+%s before xterm can send a control character', (shortcut, dialog) => {
    const terminal = document.createElement('textarea')
    terminal.className = 'xterm'
    const consume = vi.fn()
    terminal.addEventListener('keydown', consume)
    host.append(terminal)
    key(terminal, shortcut, true)
    expect(useUIStore.getState().activeDialog).toBe(dialog)
    expect(consume).not.toHaveBeenCalled()
  })
})
