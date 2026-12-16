// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceOverview, WorkspaceButton } from '../WorkspaceOverview'
import { DeleteDialog } from '../dialogs/DeleteDialog'
import { useProjectStore } from '../../stores/useProjectStore'
import { detachSessions, useSessionStore } from '../../stores/useSessionStore'
import { useUIStore, getAllSessionIds } from '../../stores/useUIStore'
import { shareResumeChecks, useResumeChecks } from '../../stores/useResumeChecks'
import { useSessionHistory } from '../../stores/useSessionHistory'
import type { Session, SessionResumeHealth } from '../../types'
import * as client from '../../api/client'

vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))
vi.mock('../../utils/activateSession', () => ({ activateSession: vi.fn() }))
import { activateSession } from '../../utils/activateSession'
import { removalMessage } from '../../utils/sessionCleanup'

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
  useProjectStore.setState({ groups: [], projects: [{ id: 'a', name: 'Alpha', path: '/alpha' }, { id: 'b', name: 'Beta', path: '/beta' }] })
  useSessionStore.setState({ sessions: [
    item('Build', { status: 'active', last_exit_code: 1, model: 'model-a' }),
    item('Deploy', { project_id: 'b', last_exit_code: 3 }),
    item('Docs', { resume_status: 'degraded' }),
    item('Old', { status: 'archived' }), item('Gone', { status: 'deleted' })
  ], activeSessionId: null })
  useResumeChecks.setState({}, true)
  useSessionHistory.setState(useSessionHistory.getInitialState())
  useUIStore.setState({ workspaceTarget: null, splitRoot: null, focusedPanelId: null, activeDialog: null, poppedOutSessionIds: new Set(), sidebarCollapsed: false, sidebarHidden: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  useSessionStore.setState({ manageSession: useSessionStore.getInitialState().manageSession })
})

const selector = (query: string) => document.querySelector<HTMLButtonElement>(query)!
const actions = (name: string) => selector(`[aria-label="Actions for ${name}"]`)

it.each(['Docs', 'Old'])('the sidebar confirms local-only removal for %s without sending CLI metadata', async id => {
  vi.useFakeTimers()
  try {
    useUIStore.getState().openDialog('delete-session', id)
    useSessionStore.getState().updateSessionInStore(id, { provider_session_id: 'private', last_output_tail: 'private' })
    act(() => root.render(<DeleteDialog />))
    expect(selector('.dialog-title').textContent).toBe('Remove from Sorcerer')
    expect(host.textContent).toContain('Quick Notes')
    expect(host.textContent).toContain('CLI history and project files stay intact')
    expect(host.textContent).not.toContain('private')
    await act(async () => selector('.dialog-btn--danger').click())
    const manage = vi.mocked(useSessionStore.getState().manageSession)
    expect(manage).toHaveBeenCalledWith(expect.objectContaining({
      action: 'remove', projectPath: '/alpha', target: expect.objectContaining({ id })
    }))
    expect(manage.mock.calls[0][0].target).not.toHaveProperty('provider_session_id')
    expect(manage.mock.calls[0][0].target).not.toHaveProperty('last_output_tail')
    act(() => vi.runAllTimers())
  } finally { vi.useRealTimers() }
})

it('blocks removal in the sidebar while the CLI, an attached terminal or a notes popout is open', () => {
  useUIStore.getState().openDialog('delete-session', 'Build')
  act(() => root.render(<DeleteDialog />))
  const confirm = selector('.dialog-btn--danger')
  expect(confirm.disabled).toBe(true)
  expect(host.textContent).toContain('Exit the CLI')
  const idle = item('Build')
  act(() => useSessionStore.setState({ sessions: [idle, item('shell', { type: 'quick-terminal', parent_session_id: idle.id })] }))
  expect(confirm.disabled).toBe(true)
  expect(host.textContent).toContain('Close attached terminals')
  act(() => {
    useSessionStore.setState({ sessions: [idle] })
    useUIStore.setState({ poppedOutSessionIds: new Set(['quicknotes:session:Build']) })
  })
  expect(confirm.disabled).toBe(true)
  expect(host.textContent).toContain('separate windows')
  expect(useSessionStore.getState().manageSession).not.toHaveBeenCalled()
})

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
  click(button('Remove from Sorcerer…'))
  expect(button('Remove from Sorcerer')).toBeTruthy()
  // Background provider discovery refreshes all rows, including unrelated targets.
  act(() => useSessionStore.setState(state => ({ sessions: state.sessions.map(s => ({ ...s })) })))
  expect(button('Remove from Sorcerer')).toBeTruthy()
  act(() => useSessionStore.getState().updateSessionInStore('Deploy', { status: 'active' }))
  expect(button('Remove from Sorcerer')).toBeUndefined()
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

it('confirms Sorcerer-only removal and shows failures in context', async () => {
  const manage = vi.fn(async () => { throw new Error('Could not save the removal') })
  useSessionStore.setState({ manageSession: manage })
  act(() => root.render(<WorkspaceOverview />))
  click(actions('Deploy'))
  click(button('Remove from Sorcerer…'))
  expect(host.textContent).toContain('permanently removes the Sorcerer entry and its Quick Notes')
  expect(host.textContent).toContain('CLI history, files, worktree and branch stay intact')
  expect(host.textContent).toContain('Nothing is committed or pushed')
  expect(host.textContent).toContain('Worktree kept at /alpha')
  click(button('Cancel'))
  expect(document.activeElement).toBe(actions('Deploy'))
  expect(manage).not.toHaveBeenCalled()
  click(actions('Deploy'))
  click(button('Remove from Sorcerer…'))
  await act(async () => button('Remove from Sorcerer').click())
  expect(manage).toHaveBeenCalledWith(expect.objectContaining({
    action: 'remove', projectPath: '/beta', target: expect.objectContaining({ id: 'Deploy', status: 'idle' })
  }))
  expect(selector('[role=alert]').textContent).toContain('Could not save the removal')
})

it('offers archive and restore even when all remaining work is archived', async () => {
  act(() => root.render(<WorkspaceOverview />))
  click(actions('Docs'))
  expect(host.textContent).toContain('Archive keeps this session and its Quick Notes')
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
  expect(button('Remove from Sorcerer…')).toBeUndefined()
  click(actions('shell'))
  expect(button('Close terminal')).toBeTruthy()
  expect(button('Archive')).toBeUndefined()
  expect(removalMessage(item('Docs'), useProjectStore.getState().projects[0])).toContain('CLI history and project files stay intact')
})

it('keeps restart-only providers quiet while surfacing real directory problems', () => {
  const opencode = item('OpenCode', { provider: 'opencode', resume_status: 'unsupported' })
  useSessionStore.setState({ sessions: [opencode] })
  const check = { canResume: false, level: 'warning' as const, reason: 'Restart only', guidance: [] }
  shareResumeChecks('a', { OpenCode: { ...check, restartOnly: true } })
  act(() => root.render(<WorkspaceOverview />))
  click(button('Review'))
  expect(rows()).toHaveLength(0)
  act(() => shareResumeChecks('a', { OpenCode: { ...check, reason: 'Missing directory' } }))
  expect(rows()).toHaveLength(1)
})

it('marks deprecated Gemini CLI sessions clearly and formats Antigravity CLI labels', async () => {
  groupAlpha()
  const deprecatedCheck: SessionResumeHealth = {
    canResume: false,
    deprecated: true,
    level: 'warning',
    reason: 'Gemini CLI has been deprecated in Sorcerer. Create a new session with Antigravity CLI instead.',
    guidance: []
  }
  const check = groupChecks().mockResolvedValue([verified, deprecatedCheck])
  const agy = item('Antigravity', { provider: 'antigravity', model: 'gemini-4-neon-high' })
  const legacy = item('LegacyGemini', { provider: 'gemini' })
  useSessionStore.setState({ sessions: [agy, legacy] })
  useSessionHistory.getState().record('Antigravity')
  useSessionHistory.getState().record('LegacyGemini')
  act(() => root.render(<WorkspaceOverview />))

  expect(button('Antigravity').textContent).toContain('Antigravity CLI')
  expect(button('LegacyGemini').textContent).toContain('Gemini CLI (Deprecated)')
  expect(button('LegacyGemini').textContent).toContain('Deprecated')
  expect(button('LegacyGemini').textContent).not.toContain('New session only')
  click(button('Review'))
  expect(rows()).toHaveLength(0)

  await act(async () => useUIStore.getState().openWorkspace('g'))
  expect(check).toHaveBeenCalledExactlyOnceWith(['Antigravity', 'LegacyGemini'], 'workspace')
  expect(button('Antigravity').textContent).toContain('Resume available')
  expect(button('LegacyGemini').textContent).toContain('Deprecated')
  expect(button('LegacyGemini').textContent).not.toContain('New session only')
  expect(button('LegacyGemini').title).toContain('Gemini CLI has been deprecated')

  click(button('History'))
  const visits = Array.from(document.querySelectorAll<HTMLButtonElement>('.history-visit'))
  expect(visits.some(v => v.textContent?.includes('Antigravity CLI'))).toBe(true)
  expect(visits.some(v => v.textContent?.includes('Gemini CLI (Deprecated)') && v.textContent?.includes('Deprecated'))).toBe(true)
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

function groupAlpha() {
  useProjectStore.setState({
    projects: [{ id: 'a', name: 'Alpha', path: '/alpha', group_id: 'g' }, { id: 'b', name: 'Beta', path: '/beta' }],
    groups: [{ id: 'g', name: 'Client work', sort_order: 0 }, { id: 'empty', name: 'Other work', sort_order: 1 }]
  })
}

it('scopes Workspace to a group, including the filter counts, archived results and new session target', () => {
  groupAlpha()
  act(() => root.render(<WorkspaceButton />))
  act(() => useUIStore.getState().openWorkspace('g'))
  const select = document.querySelector('select')!
  expect(select.selectedOptions[0].textContent).toBe('Client work')
  expect(rows()).toHaveLength(2)
  expect(button('Review').textContent).toContain('1')
  expect(button('Deploy')).toBeUndefined()
  click(button('Archived'))
  expect(rows()).toHaveLength(1)
  expect(rows()[0].textContent).toContain('Old')
  expect(activateSession).not.toHaveBeenCalled()
  click(button('New session'))
  expect(useUIStore.getState()).toMatchObject({ activeDialog: 'new-session', dialogTargetId: 'a', workspaceTarget: null })
})

it('passes a multi-project group to the new session picker without guessing a project', () => {
  groupAlpha()
  useProjectStore.setState(s => ({ projects: s.projects.map(p => ({ ...p, group_id: 'g' })) }))
  act(() => root.render(<WorkspaceButton />))
  act(() => useUIStore.getState().openWorkspace('g'))
  click(button('New session'))
  expect(useUIStore.getState()).toMatchObject({ activeDialog: 'new-session', dialogTargetId: 'group:g' })
})

it('changes an already visible Workspace in place and resets stale filters, without expanding a group', () => {
  groupAlpha()
  act(() => root.render(<WorkspaceOverview />))
  click(button('Running'))
  act(() => useUIStore.getState().openWorkspace('g'))
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(useUIStore.getState().workspaceTarget).toBeNull()
  expect(rows()).toHaveLength(2)
  expect(document.activeElement).toBe(host.querySelector('select'))
  act(() => useUIStore.getState().openWorkspace('empty'))
  expect(rows()).toHaveLength(0)
  expect(host.textContent).toContain('No projects in this group')
  expect(useUIStore.getState().expandedGroups.size).toBe(0)
  expect(activateSession).not.toHaveBeenCalled()
  click(button('Clear filters'))
  expect(rows()).toHaveLength(3)
})

it('filters by group name and keeps direct project filtering available', () => {
  groupAlpha()
  act(() => root.render(<WorkspaceOverview />))
  const input = host.querySelector('input[type=search]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'client alpha')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(rows()).toHaveLength(2)
  expect(button('Deploy')).toBeUndefined()
  expect(host.querySelector('option[value="b"]')?.textContent).toBe('Beta')
})

const verified: SessionResumeHealth = { canResume: true, level: 'ok', workspace: 'verified', reason: null, guidance: [] }
const warning: SessionResumeHealth = { canResume: false, level: 'warning', reason: 'Inspect session', guidance: [] }
function groupChecks() {
  const resumeHealthBatch = vi.fn<ReturnType<typeof client.getApi>['session']['resumeHealthBatch']>()
  vi.spyOn(client, 'getApi').mockReturnValue({ session: { resumeHealthBatch } } as unknown as ReturnType<typeof client.getApi>)
  return resumeHealthBatch
}

it('puts the last visited session first within the group and drops visit times on clear', async () => {
  groupAlpha()
  const check = groupChecks().mockResolvedValue([verified])
  const history = useSessionHistory.getState()
  history.record('Docs')
  history.record('Deploy')
  history.record('Build')
  act(() => root.render(<WorkspaceOverview />))
  expect(rows()[0].textContent).toContain('Deploy')
  await act(async () => useUIStore.getState().openWorkspace('g'))
  expect(rows()[0].textContent).toContain('Build')
  expect(rows()[1].textContent).toContain('Visited')
  act(() => history.clear())
  expect(host.textContent).not.toContain('Visited')
  expect(rows()[0].textContent).toContain('Docs')
  expect(check).toHaveBeenCalledTimes(1)
})

it('checks just the chosen group on demand, with no launch or recheck for tab changes', async () => {
  groupAlpha()
  const check = groupChecks().mockResolvedValue([verified, { ...warning, workspace: 'branch', currentBranch: 'main' },
    { ...warning, restartOnly: true }, { ...warning, workspace: 'conversation' }, { ...warning, workspace: 'directory' }])
  useSessionStore.setState(s => ({ sessions: [...s.sessions, item('Branch'), item('OpenCode', { provider: 'opencode' }),
    item('Unknown'), item('Moved'), item('Shell', { type: 'quick-terminal' }), item('Agent', { agentId: 'agent' })] }))
  useSessionHistory.getState().record('Branch')
  act(() => root.render(<WorkspaceOverview />))
  expect(check).not.toHaveBeenCalled()
  await act(async () => useUIStore.getState().openWorkspace('g'))
  expect(check).toHaveBeenCalledExactlyOnceWith(['Docs', 'Branch', 'OpenCode', 'Unknown', 'Moved'], 'workspace')
  expect(button('Build').textContent).toContain('Focus')
  expect(button('Docs').textContent).toContain('Resume available')
  expect(button('Branch').textContent).toContain('Check branch')
  expect(button('Branch').textContent).toContain('main')
  expect(button('OpenCode').textContent).toContain('New session only')
  expect(button('Unknown').textContent).toContain('Check conversation')
  expect(button('Moved').textContent).toContain('Check folder')
  click(button('Review'))
  expect(rows()).toHaveLength(3)
  click(button('History'))
  expect(selector('.history-visit').textContent).toContain('Check branch')
  expect(selector('.history-visit').textContent).toContain('feature → main')
  expect(selector('.history-visit').title).toContain('Inspect session')
  expect(selector('.history-visit').dataset.review).toBe('true')
  expect(check).toHaveBeenCalledTimes(1)
  expect(activateSession).not.toHaveBeenCalled()
  click(selector('.history-visit'))
  expect(activateSession).toHaveBeenCalledExactlyOnceWith('Branch')
})

it('ignores stale group checks, handles legacy hosts conservatively and supports a manual refresh', async () => {
  groupAlpha()
  let finish!: (results: SessionResumeHealth[]) => void
  const first = new Promise<SessionResumeHealth[]>(resolve => { finish = resolve })
  const check = groupChecks().mockReturnValueOnce(first)
    .mockResolvedValueOnce([{ ...verified, workspace: undefined }])
    .mockResolvedValueOnce([verified]).mockRejectedValueOnce(new Error('offline'))
  act(() => root.render(<WorkspaceOverview />))
  await act(async () => useUIStore.getState().openWorkspace('g'))
  expect(host.textContent).toContain('Checking')
  await act(async () => useSessionStore.getState().updateSessionInStore('Docs', { provider_session_id: 'changed', resume_status: 'ready' }))
  await act(async () => finish([verified]))
  expect(host.textContent).not.toContain('Resume available')
  await act(async () => button('Check again').click())
  expect(host.textContent).toContain('Resume available')
  await act(async () => button('Check again').click())
  expect(host.textContent).not.toContain('Resume available')
  expect(host.textContent).toContain('Check resume')
  expect(check).toHaveBeenCalledTimes(4)
})

it('does not associate a partial group response with the wrong conversation', async () => {
  groupAlpha()
  groupChecks().mockResolvedValue([verified])
  useSessionStore.setState({ sessions: [item('First'), item('Second')] })
  act(() => root.render(<WorkspaceOverview />))
  await act(async () => useUIStore.getState().openWorkspace('g'))
  expect(host.textContent).not.toContain('Resume available')
  expect(button('Review').textContent).toContain('2')
})

it('stops requesting further batches after leaving a group and keeps the exit warning for a verified conversation', async () => {
  groupAlpha()
  let finish!: (checks: SessionResumeHealth[]) => void
  const first = new Promise<SessionResumeHealth[]>(resolve => { finish = resolve })
  const check = groupChecks().mockReturnValueOnce(first)
  useSessionStore.setState({ sessions: Array.from({ length: 150 }, (_, i) => item('Job ' + i)) })
  act(() => root.render(<WorkspaceOverview />))
  await act(async () => useUIStore.getState().openWorkspace('g'))
  const ids = check.mock.calls[0][0]
  expect(ids.length).toBeLessThan(150)
  await act(async () => useUIStore.getState().openWorkspace('empty'))
  await act(async () => finish(ids.map(() => verified)))
  expect(check).toHaveBeenCalledTimes(1)
  check.mockResolvedValueOnce([verified])
  await act(async () => useSessionStore.setState({ sessions: [item('Failed', { last_exit_code: 7 })] }))
  await act(async () => useUIStore.getState().openWorkspace('g'))
  click(button('Review'))
  expect(button('Failed').textContent).toContain('Exit 7')
  expect(button('Failed').textContent).toContain('Resume available')
})

it('draws real returns, shows gaps when scoped, and opens an existing session without a restart', () => {
  groupAlpha()
  const history = useSessionHistory.getState()
  for (const id of ['Build', 'Deploy', 'Docs', 'Build']) history.record(id)
  act(() => root.render(<WorkspaceButton />))
  act(() => useUIStore.getState().openWorkspace('g'))
  click(button('History'))
  const visits = document.querySelectorAll<HTMLButtonElement>('.history-visit')
  expect(visits).toHaveLength(3)
  expect(visits[0].textContent).toContain('Build')
  expect(visits[0].textContent).toContain('2 other sessions')
  expect(document.querySelector('.history-gap')?.textContent).toContain('1 other visit')
  expect(document.querySelectorAll('.history-visit svg path').length).toBeGreaterThan(0)
  expect(button('Deploy')).toBeUndefined()
  expect(activateSession).not.toHaveBeenCalled()
  click(visits[1])
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(activateSession).toHaveBeenCalledExactlyOnceWith('Docs')
})

it('keeps history optional, confirms clearing, and does not remove any sessions or notes', () => {
  const history = useSessionHistory.getState()
  history.record('Build')
  act(() => root.render(<WorkspaceOverview />))
  click(button('History'))
  click(selector('[aria-label="Pause history"]'))
  expect(useSessionHistory.getState().recording).toBe(false)
  click(selector('[aria-label="Clear history"]'))
  click(button('Cancel'))
  expect(document.querySelectorAll('.history-visit')).toHaveLength(1)
  click(selector('[aria-label="Clear history"]'))
  click(button('Clear visits'))
  expect(document.querySelectorAll('.history-visit')).toHaveLength(0)
  expect(useSessionStore.getState().sessions).toHaveLength(5)
  expect(useSessionStore.getState().manageSession).not.toHaveBeenCalled()
  click(selector('[aria-label="Resume history"]'))
  expect(useSessionHistory.getState().recording).toBe(true)
  click(button('All'))
  expect(rows()).toHaveLength(3)
})

it('only offers to clear history filters when they hide available sessions', () => {
  groupAlpha()
  useSessionHistory.getState().record('Old')
  act(() => root.render(<WorkspaceOverview />))
  click(button('History'))
  expect(button('Clear filters')).toBeUndefined()
  expect(host.textContent).toContain('No visits to running or idle sessions')
  act(() => useSessionHistory.getState().record('Deploy'))
  const select = host.querySelector('select')!
  act(() => {
    select.value = 'group:g'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(host.textContent).toContain('No visits match')
  click(button('Clear filters'))
  expect(host.querySelector('.history-visit')?.textContent).toContain('Deploy')
})

it('falls back to all projects when a viewed group or project is removed', () => {
  groupAlpha()
  act(() => root.render(<WorkspaceOverview />))
  act(() => useUIStore.getState().openWorkspace('g'))
  expect(rows()).toHaveLength(2)
  act(() => useProjectStore.setState({ groups: [] }))
  expect(rows()).toHaveLength(3)
  const select = host.querySelector('select')!
  act(() => {
    select.value = 'b'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(rows()).toHaveLength(1)
  act(() => useProjectStore.setState(s => ({ projects: s.projects.slice(0, 1) })))
  expect(select.value).toBe('')
  expect(button('Docs')).toBeTruthy()
})

it('forgets every visit to locally removed sessions', () => {
  for (const id of ['Build', 'Docs', 'Build']) useSessionHistory.getState().record(id)
  detachSessions(new Set(['Build']))
  expect(useSessionHistory.getState().visits.map(v => v.id)).toEqual(['Docs'])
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
