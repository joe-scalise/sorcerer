// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Sidebar, sidebarWidthLimit } from '../Sidebar'
import { useUIStore, clampSidebarWidth } from '../../stores/useUIStore'

vi.mock('../../features', () => ({ getFeatures: () => ({ standaloneAgents: false }) }))
vi.mock('../AgentTree', () => ({ AgentTree: () => null }))
vi.mock('../ProjectTree', () => ({ ProjectTree: () => <div data-tree /> }))
vi.mock('../SidebarFooter', () => ({ SidebarFooter: () => <footer /> }))
vi.mock('../../stores/useSessionStore', () => ({ useSessionStore: () => ({ sessions: [] }) }))
vi.mock('../../stores/useAgentStore', () => ({
  useAgentStore: (selector?: Function) => {
    const state = { agents: [], groups: [] }
    return selector ? selector(state) : state
  }
}))
vi.mock('../../stores/useProjectStore', () => ({
  useProjectStore: (selector?: Function) => {
    const state = { projects: [], groups: [] }
    return selector ? selector(state) : state
  }
}))

it('limits saved widths and leaves room for the terminal alongside a docked inbox', () => {
  expect(clampSidebarWidth(Infinity)).toBe(260)
  expect(clampSidebarWidth(8500)).toBe(480)
  expect(clampSidebarWidth(10)).toBe(200)
  expect(sidebarWidthLimit(800, 0)).toBe(320)
  expect(sidebarWidthLimit(1200, 320)).toBe(480)
  expect(sidebarWidthLimit(1080, 560)).toBe(200)
  expect(sidebarWidthLimit(1024, 320)).toBe(384)
  expect(sidebarWidthLimit(3440, 800)).toBe(480)
})

it('clamps dragging, supports keyboard resizing and restores the preferred width on a larger screen', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const resize = (width: number) => {
    vi.stubGlobal('innerWidth', width)
    act(() => { window.dispatchEvent(new Event('resize')) })
  }
  try {
    useUIStore.setState({ sidebarCollapsed: false, sidebarHidden: false, sidebarWidth: 7000 })
    resize(1800)
    act(() => root.render(<Sidebar />))
    const handle = host.querySelector<HTMLElement>('[role=separator]')!
    const width = () => handle.getAttribute('aria-valuenow')
    const key = (key: string) => act(() => { handle.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    expect(width()).toBe('480')
    key('Home')
    expect(width()).toBe('200')
    key('ArrowRight')
    expect(width()).toBe('216')
    key('Enter')
    expect(width()).toBe('260')
    const drag = (name: string, clientX: number) => act(() => {
      const el = name === 'mousedown' ? handle : window
      el.dispatchEvent(new MouseEvent(name, { bubbles: true, clientX }))
    })
    drag('mousedown', 260)
    drag('mousemove', 1600)
    expect(width()).toBe('480')
    drag('mouseup', 1600)
    expect(useUIStore.getState().sidebarWidth).toBe(480)
    resize(800)
    expect(width()).toBe('320')
    resize(1800)
    expect(width()).toBe('480')
    drag('mousedown', 480)
    drag('mousemove', 212)
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(width()).toBe('480')
    expect(document.body.style.cursor).toBe('')
    drag('mousedown', 480)
    drag('mouseup', 50)
    expect(useUIStore.getState().sidebarCollapsed).toBe(true)
  } finally {
    act(() => root.unmount())
    useUIStore.setState(useUIStore.getInitialState())
    vi.unstubAllGlobals()
  }
})

it('defers a collapsed startup, then keeps the tree and footer across toggles', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useUIStore.setState({ sidebarCollapsed: true, sidebarHidden: false, sidebarWidth: 325 })
  const host = document.createElement('div')
  const root = createRoot(host)
  const click = (label: string) => act(() => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click())
  try {
    act(() => root.render(<Sidebar />))
    expect(host.querySelector('[data-tree]')).toBeNull()
    const footer = host.querySelector('footer')
    click('Expand sidebar')
    const tree = host.querySelector('[data-tree]')
    expect(tree).toBeTruthy()
    expect(host.querySelector('.sidebar--settled')).toBeTruthy()
    click('Collapse sidebar')
    expect(host.querySelector('.sidebar-content[hidden]')).toBeTruthy()
    expect(host.querySelector('footer')).toBe(footer)
    click('Expand sidebar')
    expect(host.querySelector('aside')?.style.width).toBe('325px')
    expect(host.querySelector('.sidebar-content[hidden]')).toBeNull()
    expect(host.querySelector('[data-tree]')).toBe(tree)
  } finally {
    act(() => root.unmount())
    useUIStore.setState(useUIStore.getInitialState())
  }
})
