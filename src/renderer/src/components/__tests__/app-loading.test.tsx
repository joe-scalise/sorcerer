// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../App'

const unsub = () => () => {}

const state = vi.hoisted(() => ({
  workspaceStatus: 'loading' as 'loading' | 'ready' | 'failed',
  retry: vi.fn(),
  emptyAnimation: 'ascii' as 'ascii' | 'particles' | 'off'
}))

vi.mock('../../components/TerminalView', () => ({ TerminalView: () => null, disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))
vi.mock('../../components/Sidebar', () => ({ Sidebar: () => <aside className="sidebar" /> }))
vi.mock('../../components/RightCompanionPanel', () => ({ RightCompanionPanel: () => <aside className="inbox-panel" /> }))
vi.mock('../../components/MainContent', () => ({ MainContent: () => <main className="main-content" /> }))
vi.mock('../../components/ParticleCanvas', () => ({ ParticleCanvas: () => <canvas className="particle-canvas-stub" /> }))
vi.mock('../../components/ContextMenu', () => ({ ContextMenu: () => null }))
vi.mock('../../components/Toast', () => ({ ToastContainer: () => null }))
vi.mock('../../components/dialogs/NewSessionDialog', () => ({ NewSessionDialog: () => null }))
vi.mock('../../components/dialogs/AddProjectDialog', () => ({ AddProjectDialog: () => null }))
vi.mock('../../components/dialogs/ImportSessionsDialog', () => ({ ImportSessionsDialog: () => null }))
vi.mock('../../components/dialogs/DeleteDialog', () => ({ DeleteDialog: () => null }))
vi.mock('../../components/dialogs/LandDialog', () => ({ LandDialog: () => null }))
vi.mock('../../components/dialogs/ArchiveDialog', () => ({ ArchiveDialog: () => null }))
vi.mock('../../components/dialogs/SettingsDialog', () => ({ SettingsDialog: () => null }))
vi.mock('../../components/dialogs/AddAgentDialog', () => ({ AddAgentDialog: () => null }))
vi.mock('../../components/dialogs/DeleteAgentDialog', () => ({ DeleteAgentDialog: () => null }))
vi.mock('../../components/QuickNotesOverlay', () => ({ QuickNotesOverlay: () => null }))
vi.mock('../../components/dialogs/EditMissionDialog', () => ({ EditMissionDialog: () => null }))
vi.mock('../../components/BriefingPanel', () => ({ BriefingPanel: () => null }))
vi.mock('../../components/dialogs/MoveToGroupDialog', () => ({ MoveToGroupDialog: () => null }))
vi.mock('../../components/dialogs/ExternalLinkDialog', () => ({ ExternalLinkDialog: () => null }))
vi.mock('../../hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }))
vi.mock('../../hooks/useWorkspaceRestore', () => ({
  useWorkspaceRestore: () => ({ status: state.workspaceStatus, retry: state.retry })
}))
vi.mock('../../hooks/useAnimationSettings', () => ({
  useAnimationSettings: () => ({
    emptyAnimation: state.emptyAnimation,
    particlesEnabled: false,
    particleIntensity: 0.5
  })
}))
vi.mock('../../features', () => ({ getFeatures: () => ({ standaloneAgents: false }) }))
vi.mock('../../stores/useProjectStore', () => ({
  useProjectStore: { getState: () => ({ loadProjects: async () => {}, loadGroups: async () => {}, projects: [], groups: [] }) }
}))
vi.mock('../../stores/useAgentStore', () => ({
  useAgentStore: { getState: () => ({ loadAgentGroups: async () => {}, groups: [], updateAgentInStore: vi.fn() }) }
}))
vi.mock('../../stores/useTeamStore', () => ({
  useTeamStore: { getState: () => ({ loadTeams: async () => {}, loadTasks: async () => {} }) }
}))
vi.mock('../../stores/useQuickNotesStore', () => ({
  useQuickNotesStore: { getState: () => ({ loadNotePanels: async () => {} }) }
}))
vi.mock('../../api/client', () => ({
  getApi: () => ({
    system: { platform: 'win32' },
    settings: { get: async () => undefined },
    teams: { onUpdate: unsub, onSessionLinked: unsub },
    popout: { onSessionUpdated: unsub, onOpened: unsub, onClosed: unsub },
    terminal: { onAgentRestarted: unsub, onAgentRunComplete: unsub, onResumeFailed: unsub },
    remote: { remoteSessionIds: async () => [] }
  })
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  state.workspaceStatus = 'loading'
  state.emptyAnimation = 'ascii'
  state.retry.mockReset()
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('App workspace restore launch screen', () => {
  it('renders AsciiBolt and status message when emptyAnimation is ascii', async () => {
    state.emptyAnimation = 'ascii'
    await act(async () => root.render(<App />))
    const status = host.querySelector('.launch-screen[role="status"]')
    expect(status).toBeTruthy()
    expect(status?.querySelector('pre.ascii-bolt.ascii-bolt--launch')).toBeTruthy()
    expect(status?.querySelector('.empty-mark')).toBeNull()
    expect(status?.querySelector('canvas')).toBeNull()
    expect(status?.textContent).toContain('Restoring workspace…')
  })

  it('renders ParticleCanvas and mark when emptyAnimation is particles', async () => {
    state.emptyAnimation = 'particles'
    await act(async () => root.render(<App />))
    const status = host.querySelector('.launch-screen[role="status"]')
    expect(status).toBeTruthy()
    expect(status?.querySelector('canvas.particle-canvas-stub')).toBeTruthy()
    expect(status?.querySelector('.empty-mark')).toBeTruthy()
    expect(status?.querySelector('pre.ascii-bolt')).toBeNull()
    expect(status?.textContent).toContain('Restoring workspace…')
  })

  it('renders static mark when emptyAnimation is off', async () => {
    state.emptyAnimation = 'off'
    await act(async () => root.render(<App />))
    const status = host.querySelector('.launch-screen[role="status"]')
    expect(status).toBeTruthy()
    expect(status?.querySelector('.empty-mark')).toBeTruthy()
    expect(status?.querySelector('pre.ascii-bolt')).toBeNull()
    expect(status?.querySelector('canvas')).toBeNull()
    expect(status?.textContent).toContain('Restoring workspace…')
  })

  it('preserves failed workspace message and Retry action inside role="status"', async () => {
    state.workspaceStatus = 'failed'
    await act(async () => root.render(<App />))
    const status = host.querySelector('[role="status"]')
    expect(status).toBeTruthy()
    expect(status?.textContent).toContain('Could not load your workspace.')
    const retryBtn = status?.querySelector<HTMLButtonElement>('button.terminal-restart-btn')
    expect(retryBtn?.textContent).toBe('Retry')
    act(() => retryBtn!.click())
    expect(state.retry).toHaveBeenCalledOnce()
  })
})
