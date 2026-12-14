// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceOverview, WorkspaceButton } from '../WorkspaceOverview'
import { useProjectStore } from '../../stores/useProjectStore'
import { detachSessions, useSessionStore } from '../../stores/useSessionStore'
import { useUIStore, getAllSessionIds } from '../../stores/useUIStore'
import { shareResumeChecks, useResumeChecks } from '../../stores/useResumeChecks'
import type { Session } from '../../types'

vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))
vi.mock('../../utils/activateSession', () => ({ activateSession: vi.fn() }))
import { activateSession } from '../../utils/activateSession'
import { deletionMessage } from '../../utils/sessionCleanup'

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
  useSessionStore.setState({ manageSession: vi.fn(async () => {}), pendingActions: {} })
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
  useSessionStore.setState({ manageSession: useSessionStore.getInitialState().manageSession })
})

const selector = (query: string) => document.querySelector<HTMLButtonElement>(query)!
const actions = (name: string) => selector(`[aria-label="Actions for ${name}"]`)

it('offers the same close action for a fresh workspace and a populated overview', () => {
  const close = vi.fn()
  act(() => root.render(<WorkspaceOverview onClose={close} />))
  click(selector('[aria-label="Close Workspace"]'))
  act(() => useSessionStore.setState({ sessions: [] }))
  click(selector('[aria-label="Close Workspace"]'))
  act(() => useProjectStore.setState({ projects: [] }))
  click(selector('[aria-label="Close Workspace"]'))
  expect(close).toHaveBeenCalledTimes(3)
  expect(useUIStore.getState().activeDialog).toBeNull()
})

it('protects running, pending, split and popped out sessions, and disallows stale confirmation', () => {
  act(() => root.render(<WorkspaceOverview />))
  expect(actions('Build')).toBeNull()
  click(actions('Deploy'))
  click(button('Delete…'))
  expect(button('Delete session')).toBeTruthy()
  // Background provider discovery refreshes all rows, including unrelated targets.
  act(() => useSessionStore.setState(state => ({ sessions: state.sessions.map(s => ({ ...s })) })))
  expect(button('Delete session')).toBeTruthy()
  act(() => useSessionStore.getState().updateSessionInStore('Deploy', { status: 'active' }))
  expect(button('Delete session')).toBeUndefined()
  expect(actions('Deploy')).toBeNull()
  act(() => useSessionStore.setState({ pendingActions: { Docs: 'restart' } }))
  expect(actions('Docs')).toBeNull()
  act(() => {
    useSessionStore.setState({ pendingActions: {} })
    useUIStore.setState({ poppedOutSessionIds: new Set(['Docs']) })
  })
  expect(actions('Docs')).toBeNull()
  act(() => {
    useUIStore.setState({ poppedOutSessionIds: new Set() })
    useUIStore.getState().splitRight('Docs')
  })
  expect(actions('Docs')).toBeNull()
  expect(useSessionStore.getState().manageSession).not.toHaveBeenCalled()
})

it('keeps delete behind explicit confirmation and shows failures in context', async () => {
  const manage = vi.fn(async () => { throw new Error('Worktree in use') })
  useSessionStore.setState({ manageSession: manage })
  act(() => root.render(<WorkspaceOverview />))
  click(actions('Deploy'))
  click(button('Delete…'))
  expect(host.textContent).toContain('ignored files')
  click(button('Cancel'))
  expect(document.activeElement).toBe(actions('Deploy'))
  expect(manage).not.toHaveBeenCalled()
  click(actions('Deploy'))
  click(button('Delete…'))
  await act(async () => button('Delete session').click())
  expect(manage).toHaveBeenCalledWith(expect.objectContaining({
    action: 'delete', projectPath: '/beta', target: expect.objectContaining({ id: 'Deploy', status: 'idle' })
  }))
  expect(selector('[role=alert]').textContent).toContain('Worktree in use')
})

it('offers archive and restore even when all remaining work is archived', async () => {
  act(() => root.render(<WorkspaceOverview />))
  click(actions('Docs'))
  expect(host.textContent).toContain('without committing or pushing')
  await act(async () => selector('.workspace-manage-actions button:nth-child(2)').click())
  expect(useSessionStore.getState().manageSession).toHaveBeenCalledWith(expect.objectContaining({ action: 'archive' }))
  act(() => useSessionStore.setState({ sessions: [item('Old', { status: 'archived' })] }))
  click(button('Archived'))
  expect(rows()).toHaveLength(1)
  click(rows()[0])
  await act(async () => button('Restore').click())
  expect(useSessionStore.getState().manageSession).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'restore' }))
  expect(activateSession).not.toHaveBeenCalled()
})

it('never offers an archive for quick terminals or implies direct project files are deleted', () => {
  useSessionStore.setState({ sessions: [item('shell', { type: 'quick-terminal', parent_session_id: 'Docs' }), item('Docs')] })
  act(() => root.render(<WorkspaceOverview />))
  click(actions('Docs'))
  expect(host.textContent).toContain('Close attached terminals')
  expect(button('Delete…')).toBeUndefined()
  click(actions('shell'))
  expect(button('Delete terminal')).toBeTruthy()
  expect(button('Archive')).toBeUndefined()
  expect(deletionMessage(item('Docs'), useProjectStore.getState().projects[0])).toContain('Project files and Git are untouched')
})

it('keeps restart-only providers quiet while surfacing real directory problems', () => {
  const gemini = item('Gemini', { provider: 'gemini', resume_status: 'unsupported' })
  useSessionStore.setState({ sessions: [gemini] })
  const check = { canResume: false, level: 'warning' as const, reason: 'Restart only', guidance: [] }
  shareResumeChecks('a', { Gemini: { ...check, restartOnly: true } })
  act(() => root.render(<WorkspaceOverview />))
  click(button('Review'))
  expect(rows()).toHaveLength(0)
  act(() => shareResumeChecks('a', { Gemini: { ...check, reason: 'Missing directory' } }))
  expect(rows()).toHaveLength(1)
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

it('drops deleted project rows, split links, and focus without removing the other pane', () => {
  act(() => root.render(<WorkspaceOverview />))
  click(button('Pair sessions'))
  click(button('Build'))
  click(button('Deploy'))
  click(button('Open split'))
  act(() => detachSessions(new Set(['Build', 'Docs', 'Old'])))
  expect(getAllSessionIds(useUIStore.getState().splitRoot!)).toEqual(['Deploy'])
  expect(useSessionStore.getState().activeSessionId).toBeNull()
  expect(rows()).toHaveLength(1)
  expect(rows()[0].textContent).toContain('Deploy')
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
