// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Sidebar } from '../Sidebar'
import { useUIStore } from '../../stores/useUIStore'

vi.mock('../../features', () => ({ getFeatures: () => ({ standaloneAgents: false }) }))
vi.mock('../AgentTree', () => ({ AgentTree: () => null }))
vi.mock('../ProjectTree', () => ({ ProjectTree: () => <div data-tree /> }))
vi.mock('../SidebarFooter', () => ({
  SidebarFooter: () => <footer />,
  useStatsPinned: () => ({ pinned: false, togglePin: vi.fn() })
}))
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
