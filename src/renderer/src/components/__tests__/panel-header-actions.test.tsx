// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MainContent } from '../MainContent'
import { useUIStore } from '../../stores/useUIStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useAgentStore } from '../../stores/useAgentStore'
import type { Session } from '../../types'

vi.mock('../TerminalView', () => ({ TerminalView: () => <div>Terminal</div>, disposeTerminal: vi.fn() }))
vi.mock('../Updates', () => ({ Updates: () => null }))
vi.mock('../OrphanWorkspaceBanner', () => ({ OrphanWorkspaceBanner: () => null }))
vi.mock('../ParticleCanvas', () => ({ ParticleCanvas: () => null }))
vi.mock('../QuickNotesEditor', () => ({ QuickNotesEditor: () => <div>Notes</div> }))
vi.mock('../../api/client', () => ({ getApi: () => ({ settings: { get: async () => 'false' } }) }))

let root: Root
let host: HTMLDivElement

const twoSplit = {
  type: 'split' as const,
  id: 'split-1',
  direction: 'horizontal' as const,
  ratio: 0.5,
  children: [
    { type: 'leaf' as const, id: 'p1', sessionId: 's1' },
    { type: 'leaf' as const, id: 'p2', sessionId: 's2' }
  ] as const
}

function getActionLabels(panel: Element): string[] {
  return [...panel.querySelectorAll<HTMLButtonElement>('.split-panel-actions button')].map(
    (btn) => btn.getAttribute('aria-label') ?? btn.textContent?.trim() ?? ''
  )
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useUIStore.setState({
    splitRoot: null,
    focusedPanelId: null,
    maximizedPanelId: null,
    focusModeSessionId: null,
    spotlightMode: true,
    spotlightIncludeSidebars: false
  })
  useSessionStore.setState({
    activeSessionId: 's1',
    sessions: [
      { id: 's1', name: 'One', status: 'active', type: 'session' },
      { id: 's2', name: 'Two', status: 'active', type: 'session' }
    ] as Session[]
  })
  useAgentStore.setState({ agents: [] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('panel header reverse-action icons', () => {
  it('shows Turn off Spotlight only on the focused split panel and hides it once clicked', async () => {
    useUIStore.setState({
      splitRoot: {
        ...twoSplit,
        children: [twoSplit.children[0], twoSplit.children[1]]
      },
      focusedPanelId: 'p1',
      spotlightMode: true,
      spotlightIncludeSidebars: false
    })

    await act(async () => root.render(<MainContent />))
    const panels = host.querySelectorAll('.split-panel')
    expect(panels).toHaveLength(2)
    expect(getActionLabels(panels[0])).toEqual(['Turn off Spotlight', 'Panel actions', 'Close panel'])
    expect(getActionLabels(panels[1])).toEqual(['Panel actions', 'Close panel'])
    expect(panels[0].querySelector<HTMLButtonElement>('.split-panel-close')?.getAttribute('title')).toBe('Close panel (Ctrl+W)')
    expect(panels[1].querySelector<HTMLButtonElement>('.split-panel-close')?.getAttribute('title')).toBe('Close panel (Ctrl+W)')

    const turnOff = panels[0].querySelector<HTMLButtonElement>('[aria-label="Turn off Spotlight"]')!
    act(() => turnOff.click())

    expect(useUIStore.getState().spotlightMode).toBe(false)
    expect(getActionLabels(panels[0])).toEqual(['Panel actions', 'Close panel'])
    expect(getActionLabels(panels[1])).toEqual(['Panel actions', 'Close panel'])
  })

  it('shows Restore on a maximized panel and restores the split layout when clicked', async () => {
    useUIStore.setState({
      splitRoot: {
        ...twoSplit,
        children: [twoSplit.children[0], twoSplit.children[1]]
      },
      focusedPanelId: 'p1',
      maximizedPanelId: 'p1',
      spotlightMode: true,
      spotlightIncludeSidebars: false
    })

    await act(async () => root.render(<MainContent />))
    const panel = host.querySelector('.split-panel')!
    expect(getActionLabels(panel)).toEqual(['Restore', 'Panel actions', 'Close panel'])

    const restore = panel.querySelector<HTMLButtonElement>('[aria-label="Restore"]')!
    act(() => restore.click())

    expect(useUIStore.getState().maximizedPanelId).toBeNull()
    expect(host.querySelectorAll('.split-panel')).toHaveLength(2)
  })

  it('shows both Turn off Spotlight and Restore on a maximized panel when Include sidebars is on', async () => {
    useUIStore.setState({
      splitRoot: {
        ...twoSplit,
        children: [twoSplit.children[0], twoSplit.children[1]]
      },
      focusedPanelId: 'p1',
      maximizedPanelId: 'p1',
      spotlightMode: true,
      spotlightIncludeSidebars: true
    })

    await act(async () => root.render(<MainContent />))
    const panel = host.querySelector('.split-panel')!
    expect(getActionLabels(panel)).toEqual(['Turn off Spotlight', 'Restore', 'Panel actions', 'Close panel'])
  })

  it('hides Turn off Spotlight on single-panel views unless Include sidebars is on', async () => {
    useUIStore.setState({
      splitRoot: null,
      focusedPanelId: null,
      maximizedPanelId: null,
      spotlightMode: true,
      spotlightIncludeSidebars: false
    })

    await act(async () => root.render(<MainContent />))
    expect(getActionLabels(host.querySelector('.split-panel')!)).toEqual(['Panel actions', 'Close panel'])
    expect(host.querySelector<HTMLButtonElement>('.split-panel-close')?.getAttribute('title')).toBe('Close panel (Ctrl+W)')

    await act(async () => useUIStore.setState({ spotlightIncludeSidebars: true }))
    expect(getActionLabels(host.querySelector('.split-panel')!)).toEqual(['Turn off Spotlight', 'Panel actions', 'Close panel'])

    await act(async () => useUIStore.setState({ spotlightMode: false }))
    expect(getActionLabels(host.querySelector('.split-panel')!)).toEqual(['Panel actions', 'Close panel'])
  })

  it('shows Turn off Spotlight on single-panel quick notes view only when Include sidebars is on', async () => {
    useSessionStore.setState({ activeSessionId: 'quicknotes:session:s1' })
    useUIStore.setState({
      splitRoot: null,
      spotlightMode: true,
      spotlightIncludeSidebars: false
    })

    await act(async () => root.render(<MainContent />))
    expect(getActionLabels(host.querySelector('.split-panel')!)).toEqual(['Panel actions', 'Close panel'])
    expect(host.querySelector<HTMLButtonElement>('.split-panel-close')?.getAttribute('title')).toBe('Close panel (Ctrl+W)')

    await act(async () => useUIStore.setState({ spotlightIncludeSidebars: true }))
    expect(getActionLabels(host.querySelector('.split-panel')!)).toEqual(['Turn off Spotlight', 'Panel actions', 'Close panel'])
  })
})
