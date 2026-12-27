// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MainContent } from '../MainContent'
import { useUIStore, findLeaf } from '../../stores/useUIStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useAgentStore } from '../../stores/useAgentStore'
import { PANEL_DRAG_MIME } from '../../utils/panelDragDrop'
import type { Session } from '../../types'

vi.mock('../TerminalView', () => ({ TerminalView: ({ sessionId }: { sessionId: string }) => <div data-testid={`term-${sessionId}`}>Terminal {sessionId}</div>, disposeTerminal: vi.fn() }))
vi.mock('../Updates', () => ({ Updates: () => null }))
vi.mock('../OrphanWorkspaceBanner', () => ({ OrphanWorkspaceBanner: () => null }))
vi.mock('../ParticleCanvas', () => ({ ParticleCanvas: () => null }))
vi.mock('../QuickNotesEditor', () => ({ QuickNotesEditor: () => <div>Notes</div> }))
vi.mock('../../api/client', () => ({
  getApi: () => ({
    settings: { get: async () => 'false' },
    session: { setActive: vi.fn(async () => {}) }
  })
}))

function createMockDataTransfer() {
  const data = new Map<string, string>()
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: (type: string, value: string) => { data.set(type, value) },
    getData: (type: string) => data.get(type) ?? '',
    clearData: () => { data.clear() },
    types: [] as string[]
  }
}

function dispatchDragEvent(
  target: EventTarget,
  type: string,
  options: { clientX?: number; clientY?: number; dataTransfer?: ReturnType<typeof createMockDataTransfer>; relatedTarget?: EventTarget | null } = {}
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: options.clientX ?? 0,
    clientY: options.clientY ?? 0,
    relatedTarget: options.relatedTarget ?? null
  })
  if (options.dataTransfer) {
    Object.defineProperty(event, 'dataTransfer', { value: options.dataTransfer })
  }
  target.dispatchEvent(event)
  return event
}

function mockShieldRect(el: HTMLElement) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 200,
    right: 400,
    bottom: 200,
    x: 0,
    y: 0,
    toJSON: () => ({})
  } as DOMRect)
}

let root: Root
let host: HTMLDivElement

const sessions = [
  { id: 'sess-a', name: 'Session A', status: 'active', type: 'session' },
  { id: 'sess-b', name: 'Session B', status: 'active', type: 'session' },
  { id: 'sess-c', name: 'Session C', status: 'active', type: 'session' }
] as Session[]

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useSessionStore.setState({ sessions, activeSessionId: 'sess-a' })
  useAgentStore.setState({ agents: [] })
  useUIStore.setState({
    focusedPanelId: 'p1',
    maximizedPanelId: null,
    focusModeSessionId: null,
    spotlightMode: true,
    splitRoot: {
      type: 'split',
      id: 'root-h',
      direction: 'horizontal',
      ratio: 0.5,
      children: [
        { type: 'leaf', id: 'p1', sessionId: 'sess-a' },
        { type: 'leaf', id: 'p2', sessionId: 'sess-b' }
      ]
    }
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('panel drag-and-drop rearrangement', () => {
  it('enables titlebar dragging in split mode, ignores action buttons, and disables drag when maximized', async () => {
    await act(async () => root.render(<MainContent />))
    const titlebars = host.querySelectorAll<HTMLDivElement>('.split-panel-titlebar')
    expect(titlebars).toHaveLength(2)
    expect(titlebars[0].draggable).toBe(true)
    expect(titlebars[0].classList.contains('split-panel-titlebar--draggable')).toBe(true)
    expect(titlebars[0].getAttribute('title')).toBe('Drag to swap or dock panel')

    // Drag start on an action button should be prevented and not mount shields
    const actionBtn = titlebars[0].querySelector<HTMLButtonElement>('.split-panel-actions button')!
    const dtBtn = createMockDataTransfer()
    let btnEvent!: MouseEvent
    act(() => {
      btnEvent = dispatchDragEvent(actionBtn, 'dragstart', { dataTransfer: dtBtn })
    })
    expect(btnEvent.defaultPrevented).toBe(true)
    expect(dtBtn.getData(PANEL_DRAG_MIME)).toBe('')
    expect(host.querySelectorAll('.split-panel-drop-shield')).toHaveLength(0)

    // Maximize panel -> dragging disabled
    act(() => useUIStore.setState({ maximizedPanelId: 'p1' }))
    const maxTitlebar = host.querySelector<HTMLDivElement>('.split-panel-titlebar')!
    expect(maxTitlebar.draggable).toBe(false)
    expect(maxTitlebar.classList.contains('split-panel-titlebar--draggable')).toBe(false)
    expect(maxTitlebar.getAttribute('title')).toBeNull()
  })

  it('mounts drop shields only on non-source panels, pauses spotlight dimming, and updates preview labels across zones', async () => {
    await act(async () => root.render(<MainContent />))
    const panels = host.querySelectorAll<HTMLDivElement>('.split-panel')
    // Before dragging, p2 is dimmed by spotlight
    expect(panels[1].classList.contains('split-panel--spotlight-dimmed')).toBe(true)

    const dt = createMockDataTransfer()
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragstart', { dataTransfer: dt })
    })
    expect(dt.getData(PANEL_DRAG_MIME)).toBe('p1')
    expect(dt.effectAllowed).toBe('move')
    expect(panels[0].classList.contains('split-panel--drag-source')).toBe(true)
    expect(panels[1].classList.contains('split-panel--spotlight-dimmed')).toBe(false)

    const shields = host.querySelectorAll<HTMLDivElement>('.split-panel-drop-shield')
    expect(shields).toHaveLength(1)
    expect(shields[0].dataset.dropPanel).toBe('p2')
    mockShieldRect(shields[0])

    const cases: Array<[number, number, string, string]> = [
      [200, 100, 'center', 'Swap'],
      [20, 100, 'center', 'Swap'],
      [380, 100, 'center', 'Swap'],
      [200, 20, 'top', 'Dock Top'],
      [200, 180, 'bottom', 'Dock Bottom']
    ]

    for (const [x, y, zone, label] of cases) {
      act(() => {
        dispatchDragEvent(shields[0], 'dragover', { clientX: x, clientY: y, dataTransfer: dt })
      })
      const preview = panels[1].querySelector('.split-panel-drop-preview')!
      expect(preview.classList.contains(`split-panel-drop-preview--${zone}`)).toBe(true)
      expect(preview.textContent).toBe(label)
    }

    // dragleave clears the preview
    act(() => {
      dispatchDragEvent(shields[0], 'dragleave', { relatedTarget: document.body })
    })
    expect(panels[1].querySelector('.split-panel-drop-preview')).toBeNull()

    // dragend clears drag state
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragend')
    })
    expect(host.querySelectorAll('.split-panel-drop-shield')).toHaveLength(0)
    expect(panels[0].classList.contains('split-panel--drag-source')).toBe(false)
    expect(panels[1].classList.contains('split-panel--spotlight-dimmed')).toBe(true)
  })

  it('suppresses top/bottom docking for 2-panel vertical splits and preserves all 5 zones for non-siblings in 3-panel splits', async () => {
    // 2-panel vertical [p1 / p2]
    useUIStore.setState({
      focusedPanelId: 'p1',
      splitRoot: {
        type: 'split',
        id: 'root-v',
        direction: 'vertical',
        ratio: 0.5,
        children: [
          { type: 'leaf', id: 'p1', sessionId: 'sess-a' },
          { type: 'leaf', id: 'p2', sessionId: 'sess-b' }
        ]
      }
    })
    await act(async () => root.render(<MainContent />))
    let panels = host.querySelectorAll<HTMLDivElement>('.split-panel')
    const dt = createMockDataTransfer()
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragstart', { dataTransfer: dt })
    })
    let shield = host.querySelector<HTMLDivElement>('.split-panel-drop-shield[data-drop-panel="p2"]')!
    mockShieldRect(shield)

    const vertCases: Array<[number, number, string, string]> = [
      [200, 10, 'center', 'Swap'],
      [200, 100, 'center', 'Swap'],
      [200, 190, 'center', 'Swap'],
      [20, 100, 'left', 'Dock Left'],
      [380, 100, 'right', 'Dock Right']
    ]
    for (const [x, y, zone, label] of vertCases) {
      act(() => {
        dispatchDragEvent(shield, 'dragover', { clientX: x, clientY: y, dataTransfer: dt })
      })
      const preview = panels[1].querySelector('.split-panel-drop-preview')!
      expect(preview.classList.contains(`split-panel-drop-preview--${zone}`)).toBe(true)
      expect(preview.textContent).toBe(label)
    }
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragend')
    })

    // 3-panel [[p1 | p2] / p3]
    await act(async () => {
      useUIStore.setState({
        focusedPanelId: 'p1',
        splitRoot: {
          type: 'split',
          id: 'outer-v',
          direction: 'vertical',
          ratio: 0.5,
          children: [
            {
              type: 'split',
              id: 'top-h',
              direction: 'horizontal',
              ratio: 0.5,
              children: [
                { type: 'leaf', id: 'p1', sessionId: 'sess-a' },
                { type: 'leaf', id: 'p2', sessionId: 'sess-b' }
              ]
            },
            { type: 'leaf', id: 'p3', sessionId: 'sess-c' }
          ]
        }
      })
    })
    panels = host.querySelectorAll<HTMLDivElement>('.split-panel')
    const dt3 = createMockDataTransfer()
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragstart', { dataTransfer: dt3 })
    })

    // p1 over sibling p2 -> left edge becomes Swap
    shield = host.querySelector<HTMLDivElement>('.split-panel-drop-shield[data-drop-panel="p2"]')!
    mockShieldRect(shield)
    act(() => {
      dispatchDragEvent(shield, 'dragover', { clientX: 20, clientY: 100, dataTransfer: dt3 })
    })
    expect(panels[1].querySelector('.split-panel-drop-preview')?.textContent).toBe('Swap')

    // p1 over non-sibling p3 -> all 5 zones stay available
    const shieldP3 = host.querySelector<HTMLDivElement>('.split-panel-drop-shield[data-drop-panel="p3"]')!
    mockShieldRect(shieldP3)
    const allZones: Array<[number, number, string]> = [
      [20, 100, 'Dock Left'],
      [380, 100, 'Dock Right'],
      [200, 15, 'Dock Top'],
      [200, 185, 'Dock Bottom'],
      [200, 100, 'Swap']
    ]
    for (const [x, y, label] of allZones) {
      act(() => {
        dispatchDragEvent(shieldP3, 'dragover', { clientX: x, clientY: y, dataTransfer: dt3 })
      })
      expect(panels[2].querySelector('.split-panel-drop-preview')?.textContent).toBe(label)
    }
  })

  it('drops on center to swap and drops on bottom edge to reshape horizontal to vertical', async () => {
    await act(async () => root.render(<MainContent />))
    const panels = host.querySelectorAll<HTMLDivElement>('.split-panel')
    const dt = createMockDataTransfer()

    // Center swap: drag p1 onto center of p2
    act(() => {
      dispatchDragEvent(panels[0].querySelector('.split-panel-titlebar')!, 'dragstart', { dataTransfer: dt })
    })
    const shieldSwap = host.querySelector<HTMLDivElement>('.split-panel-drop-shield[data-drop-panel="p2"]')!
    mockShieldRect(shieldSwap)
    act(() => {
      dispatchDragEvent(shieldSwap, 'drop', { clientX: 200, clientY: 100, dataTransfer: dt })
    })
    let state = useUIStore.getState()
    expect(state.splitRoot?.type).toBe('split')
    if (state.splitRoot?.type === 'split') {
      expect(state.splitRoot.direction).toBe('horizontal')
      expect(state.splitRoot.children.map((c) => c.id)).toEqual(['p2', 'p1'])
    }
    expect(findLeaf(state.splitRoot!, 'p1')?.sessionId).toBe('sess-a')
    expect(findLeaf(state.splitRoot!, 'p2')?.sessionId).toBe('sess-b')
    expect(state.focusedPanelId).toBe('p1')
    expect(useSessionStore.getState().activeSessionId).toBe('sess-a')

    // Edge re-split: drag p2 onto bottom of p1 -> vertical [p1 / p2]
    const dt2 = createMockDataTransfer()
    const updatedP2 = host.querySelector<HTMLDivElement>('.split-panel-titlebar')!
    act(() => {
      dispatchDragEvent(updatedP2, 'dragstart', { dataTransfer: dt2 })
    })
    const shieldEdge = host.querySelector<HTMLDivElement>('.split-panel-drop-shield[data-drop-panel="p1"]')!
    mockShieldRect(shieldEdge)
    act(() => {
      dispatchDragEvent(shieldEdge, 'drop', { clientX: 200, clientY: 185, dataTransfer: dt2 })
    })
    state = useUIStore.getState()
    expect(state.splitRoot?.type).toBe('split')
    if (state.splitRoot?.type === 'split') {
      expect(state.splitRoot.direction).toBe('vertical')
      expect(state.splitRoot.children.map((c) => c.id)).toEqual(['p1', 'p2'])
    }
    expect(findLeaf(state.splitRoot!, 'p1')?.sessionId).toBe('sess-a')
    expect(findLeaf(state.splitRoot!, 'p2')?.sessionId).toBe('sess-b')
    expect(state.focusedPanelId).toBe('p2')
    expect(useSessionStore.getState().activeSessionId).toBe('sess-b')
  })

  it('keeps sidebar-session drag-and-drop onto empty panels working without mounting drop shields', async () => {
    useUIStore.setState({
      focusedPanelId: 'p1',
      splitRoot: {
        type: 'split',
        id: 'root-h',
        direction: 'horizontal',
        ratio: 0.5,
        children: [
          { type: 'leaf', id: 'p1', sessionId: 'sess-a' },
          { type: 'leaf', id: 'p2', sessionId: null }
        ]
      }
    })
    await act(async () => root.render(<MainContent />))
    expect(host.querySelectorAll('.split-panel-drop-shield')).toHaveLength(0)

    const emptyPlaceholder = host.querySelector<HTMLDivElement>('.terminal-placeholder--empty')!
    const dt = createMockDataTransfer()
    dt.setData('application/json', JSON.stringify({ type: 'session', id: 'sess-c' }))
    act(() => {
      dispatchDragEvent(emptyPlaceholder, 'dragover', { dataTransfer: dt })
      dispatchDragEvent(emptyPlaceholder, 'drop', { dataTransfer: dt })
    })
    const state = useUIStore.getState()
    expect(findLeaf(state.splitRoot!, 'p2')?.sessionId).toBe('sess-c')
    expect(state.focusedPanelId).toBe('p2')
    expect(useSessionStore.getState().activeSessionId).toBe('sess-c')
  })
})
