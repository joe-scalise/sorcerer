// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectTree } from '../ProjectTree'
import { MainContent } from '../MainContent'
import { ContextMenu } from '../ContextMenu'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useUIStore } from '../../stores/useUIStore'
import { useAgentStore } from '../../stores/useAgentStore'
import type { Project, Session } from '../../types'

const api = vi.hoisted(() => ({
  desktop: true,
  settings: {
    get: vi.fn(async () => null)
  },
  session: {
    divergence: vi.fn(async () => null),
    resumeHealth: vi.fn(async () => null),
    diagnostics: vi.fn(async () => null),
    openRemote: vi.fn(async () => ({ opened: true }))
  }
}))

vi.mock('../../api/client', () => ({ getApi: () => api, get isElectron() { return api.desktop } }))
vi.mock('../../hooks/useProjectActivity', () => ({
  readWorktreeStatus: async () => null,
  useProjectActivity: () => ({ resumeHealthBySession: {}, providerSubAgentsBySession: {} })
}))
vi.mock('../TerminalView', () => ({ TerminalView: ({ sessionId }: { sessionId: string }) => <div data-testid={`term-${sessionId}`} /> }))
vi.mock('../ParticleCanvas', () => ({ ParticleCanvas: () => null }))
vi.mock('../EmptyWindow', () => ({ AsciiBolt: () => null, EmptyWindow: () => null }))
vi.mock('../WorkspaceOverview', () => ({ WorkspaceButton: () => null, WorkspaceOverview: () => null }))
vi.mock('../Updates', () => ({ Updates: () => null }))
vi.mock('../OrphanWorkspaceBanner', () => ({ OrphanWorkspaceBanner: () => null }))
vi.mock('../MissionPanel', () => ({ MissionPanel: () => null }))
vi.mock('../QuickNotesPanel', () => ({ QuickNotesPanel: () => null, parseQuickNotesPanelId: () => null }))
vi.mock('../../stores/useSessionHistory', () => ({ useRecordVisit: () => {} }))

let host: HTMLDivElement
let root: Root

const project: Project = { id: 'p1', name: 'flow-budget', path: 'C:\\Users\\joe\\dev\\flow-budget' }
const directSession = (override: Partial<Session> = {}): Session => ({
  id: 's-direct',
  name: 'testing',
  project_id: 'p1',
  worktree_path: 'c:/users/joe/dev/flow-budget/',
  branch: 'codex/onboarding-pilot-2026-11-14',
  status: 'active',
  ...override
})
const worktreeSession = (override: Partial<Session> = {}): Session => ({
  id: 's-wt',
  name: 'feature-wt',
  project_id: 'p1',
  worktree_path: 'C:\\Users\\joe\\.ao\\data\\worktrees\\flow-budget\\flow-budget-1',
  branch: 'flow-budget/feature-wt',
  status: 'active',
  ...override
})

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  api.desktop = true
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  useUIStore.setState({
    ...useUIStore.getInitialState(),
    expandedProjects: new Set(['p1']),
    splitRoot: null,
    focusedPanelId: null,
    contextMenu: null
  })
  useProjectStore.setState({ projects: [project], groups: [] })
  useAgentStore.setState({ agents: [] })
  useSessionStore.setState({ sessions: [directSession(), worktreeSession()], activeSessionId: 's-direct' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('direct main-repo session clarity', () => {
  it('shows a direct badge with tooltip in the sidebar using normalized path matching', () => {
    act(() => root.render(<ProjectTree />))
    const rows = Array.from(host.querySelectorAll('.tree-item--session-row'))
    expect(rows).toHaveLength(2)

    const directBadge = rows[0].querySelector('.tree-meta-badge')
    expect(directBadge?.textContent).toBe('direct')
    expect(directBadge?.getAttribute('title')).toBe('Main repository checkout on codex/onboarding-pilot-2026-11-14')
    expect(rows[0].querySelector('.tree-meta-text')?.getAttribute('title')).toBe('Main repository checkout on codex/onboarding-pilot-2026-11-14')

    expect(rows[1].querySelector('.tree-meta-badge')).toBeNull()
    expect(rows[1].querySelector('.tree-meta-text')?.getAttribute('title')).toBeNull()
    expect(api.session.divergence).toHaveBeenCalledTimes(1)
    expect(api.session.divergence).toHaveBeenCalledWith('s-wt')
  })

  it('shows a direct badge and tooltip in MainContent single-panel and split-panel headers', () => {
    act(() => root.render(<MainContent />))
    const expectedTitle = 'Main repository checkout on codex/onboarding-pilot-2026-11-14 — not a separate worktree'
    expect(host.querySelector('.split-panel-direct-badge')?.textContent).toBe('direct')
    expect(host.querySelector('.split-panel-direct-badge')?.getAttribute('title')).toBe(expectedTitle)
    expect(host.querySelector('.split-panel-branch')?.getAttribute('title')).toBe(expectedTitle)

    act(() => {
      useUIStore.setState({
        splitRoot: {
          type: 'split',
          id: 'split-1',
          direction: 'horizontal',
          ratio: 0.5,
          children: [
            { type: 'leaf', id: 'leaf-1', sessionId: 's-direct' },
            { type: 'leaf', id: 'leaf-2', sessionId: 's-wt' }
          ]
        },
        focusedPanelId: 'leaf-1'
      })
    })
    const headers = Array.from(host.querySelectorAll('.split-panel-titlebar'))
    expect(headers).toHaveLength(2)
    expect(headers[0].querySelector('.split-panel-direct-badge')?.textContent).toBe('direct')
    expect(headers[0].querySelector('.split-panel-direct-badge')?.getAttribute('title')).toBe(expectedTitle)
    expect(headers[1].querySelector('.split-panel-direct-badge')).toBeNull()
    expect(headers[1].querySelector('.split-panel-branch')?.getAttribute('title')).toBeNull()
  })

  it('labels path actions as Repository Path for direct sessions and Worktree Path for worktrees', async () => {
    const labels = () => Array.from(document.querySelectorAll('.context-menu-label')).map((el) => el.textContent)

    useUIStore.setState({ contextMenu: { x: 10, y: 10, type: 'session', targetId: 's-direct' } })
    await act(async () => root.render(<ContextMenu />))
    expect(labels()).toContain('Copy Repository Path')
    expect(labels()).toContain('Open Repository Path')
    expect(labels()).not.toContain('Copy Worktree Path')
    expect(labels()).not.toContain('Open Worktree Path')
    expect(labels()).not.toContain('Land on Main')

    useUIStore.setState({ contextMenu: { x: 10, y: 10, type: 'session', targetId: 's-wt' } })
    await act(async () => root.render(<ContextMenu />))
    expect(labels()).toContain('Copy Worktree Path')
    expect(labels()).toContain('Open Worktree Path')
    expect(labels()).toContain('Land on Main')

    useSessionStore.setState({ sessions: [directSession({ id: 's-arch', status: 'archived' })] })
    useUIStore.setState({ contextMenu: { x: 10, y: 10, type: 'session', targetId: 's-arch' } })
    await act(async () => root.render(<ContextMenu />))
    expect(labels()).toContain('Copy Repository Path')
    expect(labels()).toContain('Open Repository Path')
    expect(labels()).not.toContain('Copy Worktree Path')
  })
})
