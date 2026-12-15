// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MainContent } from '../MainContent'
import { useUIStore, findLeaf } from '../../stores/useUIStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useAgentStore } from '../../stores/useAgentStore'
import type { Session, Agent } from '../../types'

vi.mock('../TerminalView', () => ({ TerminalView: () => <div>Terminal</div>, disposeTerminal: vi.fn() }))
vi.mock('../Updates', () => ({ Updates: () => null }))
vi.mock('../OrphanWorkspaceBanner', () => ({ OrphanWorkspaceBanner: () => null }))
vi.mock('../ParticleCanvas', () => ({ ParticleCanvas: () => null }))
vi.mock('../QuickNotesEditor', () => ({ QuickNotesEditor: () => <div>Notes</div> }))
vi.mock('../../api/client', () => ({ getApi: () => ({ settings: { get: async () => 'false' } }) }))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useUIStore.setState({ splitRoot: null, focusedPanelId: null, maximizedPanelId: null, focusModeSessionId: null, spotlightMode: false })
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  useAgentStore.setState({ agents: [] })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it.each(['session', 'quick-terminal', 'agent', 'notes', 'empty'])('expands the selected %s panel without adding or removing panels', async (kind) => {
  const sessionId = kind === 'notes' ? 'quicknotes:session:parent' : kind === 'empty' ? null : 'target'
  useSessionStore.setState({
    activeSessionId: 'parent',
    sessions: [{ id: 'parent', name: 'Parent', status: 'active', type: 'session' },
      ...(kind === 'session' || kind === 'quick-terminal'
        ? [{ id: 'target', name: 'Target', status: 'active', type: kind }] : [])] as Session[]
  })
  if (kind === 'agent') useAgentStore.setState({ agents: [{ id: 'target', name: 'Target', status: 'active' } as Agent] })
  useUIStore.setState({
    focusedPanelId: 'first',
    splitRoot: { type: 'split', id: 'rows', direction: 'vertical', ratio: 0.5, children: [
      { type: 'split', id: 'columns', direction: 'horizontal', ratio: 0.5, children: [
        { type: 'leaf', id: 'first', sessionId: 'parent' },
        { type: 'leaf', id: 'target-pane', sessionId }
      ] }, { type: 'leaf', id: 'bottom', sessionId: null }
    ] }
  })
  await act(async () => root.render(<MainContent />))
  act(() => (host.querySelectorAll('[aria-label="Panel actions"]')[1] as HTMLButtonElement).click())
  const menu = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(menu.find(button => button.textContent === 'Expand horizontally')?.disabled).toBe(true)
  const expand = menu.find(button => button.textContent === 'Expand vertically')!
  expect(expand.disabled).toBe(false)
  act(() => expand.click())
  const state = useUIStore.getState()
  expect(state.splitRoot?.type === 'split' && state.splitRoot.direction).toBe('horizontal')
  expect(state.focusedPanelId).toBe('target-pane')
  expect(findLeaf(state.splitRoot!, 'target-pane')?.sessionId).toBe(sessionId)
  expect(host.querySelectorAll('.split-panel')).toHaveLength(3)
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

it('supports keyboard and double-click resizing and balances both axes from an empty panel menu', async () => {
  useUIStore.setState({
    focusedPanelId: 'first',
    splitRoot: { type: 'split', id: 'columns', direction: 'horizontal', ratio: 0.6, children: [
      { type: 'leaf', id: 'first', sessionId: null },
      { type: 'split', id: 'rows', direction: 'vertical', ratio: 0.35, children: [
        { type: 'leaf', id: 'second', sessionId: null },
        { type: 'leaf', id: 'third', sessionId: null }
      ] }
    ] }
  })
  await act(async () => root.render(<MainContent />))
  const columns = host.querySelector<HTMLElement>('[role="separator"][aria-label="Resize columns"]')!
  const rows = host.querySelector<HTMLElement>('[role="separator"][aria-label="Resize rows"]')!
  const press = (divider: HTMLElement, key: string) => act(() => {
    divider.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
  })
  expect(columns.getAttribute('aria-orientation')).toBe('vertical')
  expect(rows.getAttribute('aria-orientation')).toBe('horizontal')
  act(() => { columns.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(columns.getAttribute('aria-valuenow')).toBe('50')
  expect(rows.getAttribute('aria-valuenow')).toBe('35')
  press(rows, 'Enter')
  expect(rows.getAttribute('aria-valuenow')).toBe('50')
  press(columns, 'ArrowRight')
  press(rows, 'ArrowUp')
  expect(columns.getAttribute('aria-valuenow')).toBe('52')
  expect(rows.getAttribute('aria-valuenow')).toBe('48')
  act(() => host.querySelectorAll<HTMLButtonElement>('[aria-label="Panel actions"]')[2].click())
  const balance = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Balance Layout')!
  act(() => balance.click())
  expect(columns.getAttribute('aria-valuenow')).toBe('50')
  expect(rows.getAttribute('aria-valuenow')).toBe('50')
  expect(useUIStore.getState().focusedPanelId).toBe('first')
  expect(document.querySelector('[role="menu"]')).toBeNull()
})

it('omits layout commands when restore leaves a single panel', async () => {
  useUIStore.setState({ focusedPanelId: 'only', splitRoot: { type: 'leaf', id: 'only', sessionId: null } })
  await act(async () => root.render(<MainContent />))
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Panel actions"]')!.click())
  const menu = document.querySelector('[role="menu"]')!
  expect(menu.textContent).toContain('Spotlight')
  expect(menu.textContent).not.toContain('Balance Layout')
  expect(host.querySelector('.split-divider')).toBeNull()
})
