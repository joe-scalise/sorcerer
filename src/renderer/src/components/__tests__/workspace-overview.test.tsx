// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceOverview, WorkspaceButton } from '../WorkspaceOverview'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useUIStore, getAllSessionIds } from '../../stores/useUIStore'
import { shareResumeChecks, useResumeChecks } from '../../stores/useResumeChecks'
import type { Session } from '../../types'

vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))
vi.mock('../../utils/activateSession', () => ({ activateSession: vi.fn() }))
import { activateSession } from '../../utils/activateSession'

let root: Root
let host: HTMLDivElement
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.workspace-row'))
const button = (name: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes(name))!
const click = (b: HTMLElement) => act(() => b.click())
const item = (id: string, overrides: Partial<Session> = {}): Session => ({
  id, project_id: 'a', name: id, worktree_path: '/alpha', status: 'idle', branch: 'feature', ...overrides
})

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  useProjectStore.setState({ projects: [{ id: 'a', name: 'Alpha', path: '/alpha' }, { id: 'b', name: 'Beta', path: '/beta' }] })
  useSessionStore.setState({ sessions: [
    item('Build', { status: 'active', last_exit_code: 1, model: 'model-a' }),
    item('Deploy', { project_id: 'b', last_exit_code: 3 }),
    item('Docs', { resume_status: 'degraded' }),
    item('Old', { status: 'archived' }), item('Gone', { status: 'deleted' })
  ], activeSessionId: null })
  useResumeChecks.setState({}, true)
  useUIStore.setState({ splitRoot: null, focusedPanelId: null, activeDialog: null, poppedOutSessionIds: new Set(), sidebarCollapsed: false, sidebarHidden: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('shows a Quick switch shortcut in Workspace only when its sidebar field is hidden', () => {
  act(() => root.render(<WorkspaceOverview />))
  expect(button('Quick switch')).toBeUndefined()
  act(() => useUIStore.setState({ sidebarCollapsed: true }))
  expect(button('Quick switch')).toBeTruthy()
  act(() => useUIStore.setState({ sidebarCollapsed: false, sidebarHidden: true }))
  expect(button('Quick switch')).toBeTruthy()
})

it('uses live warnings, idle exit codes and explicit running state without inspecting terminal output', () => {
  act(() => root.render(<WorkspaceOverview />))
  expect(rows()).toHaveLength(3)
  click(button('Review'))
  expect(rows()).toHaveLength(2)
  expect(rows()[0].textContent).toContain('Exit 3')
  act(() => shareResumeChecks('a', { Docs: { canResume: true, level: 'ok', reason: null, guidance: [] } }))
  expect(rows()).toHaveLength(1)
  click(button('Running'))
  expect(rows()[0].textContent).toContain('model-a')
  click(rows()[0])
  expect(activateSession).toHaveBeenCalledWith('Build')
})

it('keeps the left pick across project changes and opens a split without starting either session', () => {
  act(() => root.render(<WorkspaceOverview />))
  click(button('Pair sessions'))
  click(button('Build'))
  const select = host.querySelector('select')!
  act(() => { select.value = 'b'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(rows()).toHaveLength(1)
  click(rows()[0])
  expect(host.querySelector('[aria-label^="Remove Left"]')?.textContent).toContain('Alpha / Build')
  expect(host.querySelector('[aria-label^="Remove Right"]')?.textContent).toContain('Beta / Deploy')
  click(button('Open split'))
  const { splitRoot } = useUIStore.getState()
  expect(getAllSessionIds(splitRoot!)).toEqual(['Build', 'Deploy'])
  expect(useSessionStore.getState().activeSessionId).toBe('Build')
  expect(useSessionStore.getState().sessions[1].status).toBe('idle')
  expect(activateSession).not.toHaveBeenCalled()
})

it('excludes popped out sessions from pairing and preserves existing split layouts', () => {
  useUIStore.setState({ poppedOutSessionIds: new Set(['Docs']) })
  act(() => root.render(<WorkspaceOverview />))
  click(button('Pair sessions'))
  expect(button('Docs').disabled).toBe(true)
  act(() => useUIStore.getState().splitRight('Build'))
  expect(button('Pair sessions')).toBeUndefined()
  expect(button('Open split')).toBeUndefined()
})

it('marks the current session in the titlebar dialog and closes on selection', () => {
  useSessionStore.setState({ activeSessionId: 'Build' })
  act(() => root.render(<WorkspaceButton />))
  click(button('Workspace'))
  expect(button('Build').getAttribute('aria-current')).toBe('true')
  click(button('Deploy'))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(activateSession).toHaveBeenCalledWith('Deploy')
})

it('offers a project first and then a session or import when there is no previous work', () => {
  useSessionStore.setState({ sessions: [] })
  act(() => root.render(<WorkspaceOverview />))
  click(button('Import sessions'))
  expect(useUIStore.getState().activeDialog).toBe('import-sessions')
  act(() => useProjectStore.setState({ projects: [] }))
  click(button('Add project'))
  expect(useUIStore.getState().activeDialog).toBe('add-project')
})
