// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarFooter } from '../SidebarFooter'
import { ProjectTree } from '../ProjectTree'
import { SettingsDialog } from '../dialogs/SettingsDialog'
import { ImportSessionsDialog } from '../dialogs/ImportSessionsDialog'
import { useToastStore } from '../../stores/useToastStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useUIStore } from '../../stores/useUIStore'
import { revealProject } from '../../utils/revealProject'
import { resolveNewSessionProjectId } from '../../utils/newSessionDefaults'
import type { Project, Session } from '../../types'

const api = vi.hoisted(() => ({
  desktop: true,
  project: { addPath: vi.fn(), list: vi.fn() },
  session: { create: vi.fn(), list: vi.fn(), scanImports: vi.fn(), import: vi.fn() },
  settings: { get: vi.fn(async (_key: string) => undefined) },
  system: { userInfo: vi.fn(async () => ({ username: 'alice' })), accountPicture: vi.fn(async () => null) }
}))
vi.mock('../../api/client', () => ({ getApi: () => api, get isElectron() { return api.desktop } }))
vi.mock('../Updates', () => ({ SidebarUpdate: () => null, UpdateActions: () => null, UpdateSummary: () => null }))
vi.mock('../../hooks/useProjectActivity', () => ({
  readWorktreeStatus: async () => null,
  useProjectActivity: () => ({ resumeHealthBySession: {}, providerSubAgentsBySession: {} })
}))

let host: HTMLDivElement
let root: Root
const project: Project = { id: 'a', name: 'Alpha', path: '/alpha' }
const second: Project = { id: 'b', name: 'Beta', path: '/beta', group_id: 'g' }
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id, name: id, project_id: 'a', worktree_path: '/alpha', branch: 'main', status: 'active', ...extra
})
const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click())
const footer = (collapsed = false) => act(async () => root.render(<SidebarFooter width={260} collapsed={collapsed} />))

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  vi.stubGlobal('__APP_VERSION__', 'test')
  api.desktop = true
  useUIStore.setState(useUIStore.getInitialState())
  useProjectStore.setState({ projects: [project], groups: [] })
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('toggles all project groups and folders, including archives, without changing agent groups', () => {
  useProjectStore.setState({ projects: [project, second], groups: [{ id: 'g', name: 'Work', sort_order: 0 }] })
  useSessionStore.setState({ sessions: [session('alpha'), session('old', { project_id: 'b', worktree_path: '/beta', status: 'archived' })] })
  useUIStore.setState({ expandedProjects: new Set(['b']), expandedGroups: new Set(['agents']) })
  act(() => root.render(<ProjectTree />))
  const expand = '[aria-label="Expand all projects"]'
  click(expand)
  expect(useUIStore.getState().expandedGroups).toEqual(new Set(['g', 'agents']))
  expect(useUIStore.getState().expandedProjects).toEqual(new Set(['a', 'b']))
  click('[aria-label="Collapse all projects"]')
  expect(useUIStore.getState().expandedProjects.size).toBe(0)
  expect(useUIStore.getState().expandedGroups).toEqual(new Set(['agents']))
  click(expand)
  expect(useUIStore.getState().expandedGroups.has('g')).toBe(true)
  expect(useUIStore.getState().expandedProjects.size).toBe(2)
  const archived = host.querySelector<HTMLButtonElement>('.tree-archived-divider')!
  expect(archived.getAttribute('aria-expanded')).toBe('false')
  expect(host.querySelector('.tree-item--archived')).toBeNull()
  act(() => archived.click())
  expect(host.querySelector('.tree-item--archived')).toBeTruthy()
  act(() => archived.click())
  const original = HTMLElement.prototype.scrollIntoView
  const reveal = vi.fn()
  HTMLElement.prototype.scrollIntoView = reveal
  try {
    act(() => useSessionStore.getState().setActiveSession('old'))
    expect(archived.getAttribute('aria-expanded')).toBe('true')
    expect(reveal).toHaveBeenCalledOnce()
  } finally {
    HTMLElement.prototype.scrollIntoView = original
  }
})

it('starts with text-only group headings and saves the optional shadow from Appearance', async () => {
  useUIStore.getState().openDialog('settings')
  await act(async () => root.render(<SettingsDialog />))
  const tab = [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')]
    .find(button => button.textContent === 'Appearance')!
  await act(async () => tab.click())
  const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Group shadows"]')
  expect(toggle?.getAttribute('aria-checked')).toBe('false')
  const saved = () => JSON.parse(localStorage.getItem('sorcerer-ui-store')!).state
  act(() => toggle!.click())
  expect(toggle?.getAttribute('aria-checked')).toBe('true')
  expect(saved().groupShadows).toBe(true)
  act(() => toggle!.click())
  expect(saved().groupShadows).toBe(false)
})

describe('contextual creation', () => {
  it('starts a session in the chosen folder, and keeps group and project actions separate', () => {
    act(() => root.render(<ProjectTree />))
    click('[aria-label="New session in Alpha"]')
    expect(useUIStore.getState()).toMatchObject({ activeDialog: 'new-session', dialogTargetId: 'a' })
    expect(useUIStore.getState().expandedProjects.size).toBe(0)
    click('.projects-header [aria-label="Add project"]')
    expect(useUIStore.getState()).toMatchObject({ activeDialog: 'add-project', dialogTargetId: null })
    click('[aria-label="Project actions"]')
    expect(useUIStore.getState().contextMenu?.type).toBe('projects-header')
  })

  it('shows an inline Add project button in the empty state and opens the add-project dialog', () => {
    useProjectStore.setState({ projects: [], groups: [] })
    act(() => root.render(<ProjectTree />))
    expect(host.querySelector('.projects-empty')?.textContent).toContain('No projects yet')
    const button = host.querySelector<HTMLButtonElement>('.projects-empty-action')!
    expect(button.textContent).toBe('Add project')
    act(() => button.click())
    expect(useUIStore.getState()).toMatchObject({ activeDialog: 'add-project', dialogTargetId: null })
  })

  it('keeps New session last and separate from the folder toggle as sessions are added', () => {
    vi.useFakeTimers()
    act(() => root.render(<ProjectTree />))
    const create = host.querySelector<HTMLButtonElement>('[aria-label="New session in Alpha"]')!
    const lastAction = () => host.querySelector('.project-actions')?.lastElementChild
    expect(lastAction()).toBe(create)
    act(() => useSessionStore.setState({ sessions: [session('first')] }))

    for (const expanded of [false, true]) {
      if (expanded) click('[data-project-id="a"] .tree-label')
      expect(lastAction()).toBe(create)
      act(() => create.click())
      expect(useUIStore.getState()).toMatchObject({ activeDialog: 'new-session', dialogTargetId: 'a' })
      expect(useUIStore.getState().expandedProjects.has('a')).toBe(expanded)
      act(() => useUIStore.getState().closeDialog())
      act(() => vi.advanceTimersByTime(150))
      expect(useUIStore.getState().activeDialog).toBeNull()
    }
  })

  it.each(['settings', 'new-session'] as const)('keeps %s open when the previous dialog finishes closing', next => {
    vi.useFakeTimers()
    const { openDialog, closeDialog } = useUIStore.getState()
    openDialog('new-session', 'a')
    closeDialog()
    vi.advanceTimersByTime(100)
    const target = next === 'new-session' ? 'b' : undefined
    openDialog(next, target)
    vi.advanceTimersByTime(50)
    expect(useUIStore.getState()).toMatchObject({
      activeDialog: next, dialogTargetId: target ?? null, dialogClosing: false
    })
    closeDialog()
    vi.advanceTimersByTime(150)
    expect(useUIStore.getState()).toMatchObject({
      activeDialog: null, dialogTargetId: null, dialogClosing: false
    })
  })

  it('preserves the original project row and reveals its group after re-adding its folder', async () => {
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const projects = [project, second]
    useProjectStore.setState({ projects })
    useUIStore.setState({ searchOpen: true, searchQuery: 'alpha', sidebarSelection: { type: 'project', id: 'a' } })
    api.project.addPath.mockResolvedValueOnce({ ...second })
    const saved = await useProjectStore.getState().addProjectByPath('/beta/')
    expect(useProjectStore.getState().projects).toBe(projects)
    revealProject(saved!)
    const ui = useUIStore.getState()
    expect(ui.searchOpen).toBe(false)
    expect(ui.searchQuery).toBe('')
    expect(ui.expandedGroups.has('g')).toBe(true)
    expect(ui.expandedProjects.has('b')).toBe(true)
    expect(resolveNewSessionProjectId()).toBe('b')
  })

  it('preserves the rail while making a created session the default for the next one', () => {
    useProjectStore.setState({ projects: [project, second] })
    useSessionStore.setState({ sessions: [session('beta', { project_id: 'b' })] })
    useUIStore.setState({ sidebarCollapsed: true, searchQuery: 'alpha', sidebarSelection: { type: 'project', id: 'a' } })
    revealProject(second, 'beta')
    expect(useUIStore.getState()).toMatchObject({
      sidebarCollapsed: true, searchQuery: '', sidebarSelection: { type: 'session', id: 'beta' }
    })
    expect(resolveNewSessionProjectId()).toBe('b')
  })

  it('uses the active session after switching projects from the rail or losing an old selection', () => {
    useProjectStore.setState({ projects: [project, second] })
    useSessionStore.setState({ sessions: [session('alpha'), session('beta', { project_id: 'b' })] })
    useUIStore.setState({ sidebarCollapsed: true, sidebarSelection: { type: 'project', id: 'a' } })
    useSessionStore.getState().setActiveSession('beta')
    expect(resolveNewSessionProjectId()).toBe('b')
    for (const type of ['project', 'project-group', 'session'] as const) {
      useUIStore.setState({ sidebarSelection: { type, id: 'deleted' } })
      expect(resolveNewSessionProjectId()).toBe('b')
    }
  })

  it('opens a created session in the visible maximized pane and keeps the other pane intact', async () => {
    useProjectStore.setState({ projects: [project, second] })
    useSessionStore.setState({ sessions: [session('first'), session('second')], activeSessionId: 'first' })
    useUIStore.setState({
      splitRoot: { type: 'split', id: 'pair', direction: 'horizontal', ratio: 0.5, children: [
        { type: 'leaf', id: 'left', sessionId: 'first' },
        { type: 'leaf', id: 'right', sessionId: 'second' }
      ] },
      focusedPanelId: 'left', maximizedPanelId: 'right'
    })
    api.session.create.mockResolvedValueOnce(session('new', { project_id: 'b' }))
    await useSessionStore.getState().createSession('b', 'new')
    expect(useSessionStore.getState().activeSessionId).toBe('new')
    expect(useUIStore.getState()).toMatchObject({
      focusedPanelId: 'right', maximizedPanelId: 'right',
      splitRoot: { children: [{ sessionId: 'first' }, { sessionId: 'new' }] }
    })
    expect(resolveNewSessionProjectId()).toBe('b')
  })

  it.each([false, true])('targets the surviving project when closing a focused pane (nested=%s)', nested => {
    useProjectStore.setState({ projects: [project, second] })
    useSessionStore.setState({ sessions: [session('first'), session('other'), session('beta', { project_id: 'b' })], activeSessionId: 'first' })
    const ui = useUIStore.getState()
    ui.splitRight('beta')
    if (nested) ui.splitDown('other')
    useSessionStore.getState().setActiveSession('beta')
    expect(resolveNewSessionProjectId()).toBe('b')
    ui.closePanel(useUIStore.getState().focusedPanelId!)
    expect(resolveNewSessionProjectId()).toBe('a')
    expect(useSessionStore.getState().activeSessionId).toBe('first')
    expect(Boolean(useUIStore.getState().splitRoot)).toBe(nested)
  })

  it('shows how many selected sessions arrived and reveals the successful import', async () => {
    vi.useFakeTimers()
    const imported = session('first')
    api.session.scanImports.mockResolvedValueOnce(['first', 'second'].map(id => ({
      id, providerSessionId: id, provider: 'copilot', projectName: 'Alpha', cwd: '/alpha'
    })))
    api.session.import.mockResolvedValueOnce([imported])
    api.project.list.mockResolvedValueOnce([project])
    api.session.list.mockResolvedValueOnce([imported])
    useUIStore.getState().openDialog('import-sessions')
    await act(async () => root.render(<ImportSessionsDialog />))
    const boxes = host.querySelectorAll<HTMLInputElement>('.import-session-card input')
    expect(boxes).toHaveLength(2)
    act(() => boxes.forEach(box => box.click()))
    const submit = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'Import Selected')!
    await act(async () => submit.click())
    expect(useSessionStore.getState().activeSessionId).toBe(imported.id)
    expect(useUIStore.getState().expandedProjects.has('a')).toBe(true)
    expect(useToastStore.getState().toasts.at(-1)?.message).toContain('Imported 1 of 2 sessions')
    act(() => vi.runAllTimers())
  })

  it('keeps Focus Mode on failure and leaves it when a new session is ready', async () => {
    useSessionStore.setState({ sessions: [session('first')], activeSessionId: 'first' })
    useUIStore.getState().enterFocusMode('first')
    api.session.create.mockResolvedValueOnce(null).mockResolvedValueOnce(session('new'))
    await useSessionStore.getState().createSession('a', 'new')
    expect(useUIStore.getState().focusModeSessionId).toBe('first')
    await useSessionStore.getState().createSession('a', 'new')
    expect(useUIStore.getState().focusModeSessionId).toBeNull()
    expect(useSessionStore.getState().activeSessionId).toBe('new')
  })
})

describe('sidebar profile', () => {
  it('tracks the earliest current run, excluding agents and stopped sessions, and stops when collapsed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 0, 2, 13, 30))
    const now = Date.now() / 1000
    const shell = session('shell', { created_at: now - 7200, type: 'quick-terminal' })
    const active = session('work', { created_at: now - 36000, started_at: now - 600 })
    useSessionStore.setState({ sessions: [
      session('agent', { started_at: now - 10800, agentId: 'bot' }),
      session('finished', { status: 'idle', started_at: now - 14400 }), active, shell
    ] })
    await footer()
    const status = () => host.querySelector('.user-status')
    const elapsed = () => host.querySelector('.user-status-elapsed')?.textContent
    expect(status()?.textContent).toContain('Active since')
    expect(status()?.getAttribute('aria-label')).toContain('2 running sessions')
    expect(elapsed()).toBe('2h')
    act(() => vi.advanceTimersByTime(60000))
    expect(elapsed()).toBe('2h 1m')
    act(() => useSessionStore.setState({ sessions: [active] }))
    expect(elapsed()).toBe('11m')
    await footer(true)
    expect(status()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    await footer()
    act(() => useSessionStore.setState({ sessions: [] }))
    expect(status()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not invent a duration for an active session with no known start', async () => {
    useSessionStore.setState({ sessions: [session('untimed')] })
    await footer()
    expect(host.querySelector('.user-status')?.textContent).toBe('1 running session')
    expect(host.querySelector('.user-status-start')).toBeNull()
  })

  it.each([true, false])('keeps feedback in Settings with an unprefilled public issue link (desktop=%s)', async desktop => {
    api.desktop = desktop
    await footer()
    expect(host.querySelector('.user-name')?.textContent).toBe('Alice')
    expect(host.querySelector('.sidebar-footer')?.querySelectorAll('button')).toHaveLength(1)
    await footer(true)
    expect(host.querySelector('.sidebar-footer')?.querySelectorAll('button')).toHaveLength(1)
    click('[aria-label="Settings"]')
    await act(async () => root.render(<SettingsDialog />))
    const link = host.querySelector<HTMLAnchorElement>('a.settings-feedback-link')!
    expect(link.href).toBe('https://github.com/joe-scalise/sorcerer/issues/new')
    expect(link.rel).toContain('noreferrer')
    expect(link.target).toBe('_blank')
    expect(host.textContent).toContain('public GitHub issue')
    expect(host.textContent).not.toContain('Show feedback button')
    const tabs = Array.from(host.querySelectorAll('.settings-nav-label'), label => label.textContent)
    if (desktop) {
      expect(tabs).toContain('Appearance')
    } else {
      expect(tabs).toEqual(['General', 'Keybindings', 'Providers'])
      expect(api.settings.get).not.toHaveBeenCalled()
    }
  })
})
