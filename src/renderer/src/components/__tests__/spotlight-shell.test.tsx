// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../App'
import { useUIStore } from '../../stores/useUIStore'
import { useSessionStore } from '../../stores/useSessionStore'

const unsub = () => () => {}

vi.mock('../../components/TerminalView', () => ({ TerminalView: () => null, disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))
vi.mock('../../components/Sidebar', () => ({ Sidebar: () => <aside className="sidebar" /> }))
vi.mock('../../components/RightCompanionPanel', () => ({ RightCompanionPanel: () => <aside className="inbox-panel" /> }))
vi.mock('../../components/MainContent', () => ({ MainContent: () => <main className="main-content" /> }))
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
vi.mock('../../hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }))
vi.mock('../../hooks/useWorkspaceRestore', () => ({ useWorkspaceRestore: () => ({ status: 'ready', retry: vi.fn() }) }))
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
  useUIStore.setState({
    spotlightMode: true,
    spotlightBlur: 1.6,
    spotlightIncludeSidebars: false,
    splitRoot: null,
    activeDialog: null
  })
  useSessionStore.setState({ sessions: [], activeSessionId: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('App shell Spotlight sidebar dimming and blur CSS variable', () => {
  it('sets --spotlight-blur and omits app-shell--spotlight-sidebars by default', async () => {
    await act(async () => root.render(<App />))
    const shell = host.querySelector<HTMLDivElement>('.app-shell')!
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(false)
    expect(shell.style.getPropertyValue('--spotlight-blur')).toBe('1.6px')
  })

  it('applies app-shell--spotlight-sidebars only when spotlightMode, spotlightIncludeSidebars, no dialog, and active session or split exist', async () => {
    await act(async () => root.render(<App />))
    const shell = host.querySelector<HTMLDivElement>('.app-shell')!

    // Include sidebars on, but no active session or split -> still not dimmed
    await act(async () => useUIStore.setState({ spotlightIncludeSidebars: true }))
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(false)

    // Active session selected -> dimmed
    await act(async () => useSessionStore.setState({ activeSessionId: 'session-1' }))
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(true)

    // Dialog open -> not dimmed
    await act(async () => useUIStore.setState({ activeDialog: 'settings' }))
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(false)

    // Dialog closed, split layout active without activeSessionId -> dimmed
    await act(async () => {
      useUIStore.setState({
        activeDialog: null,
        splitRoot: { type: 'leaf', id: 'leaf-1', sessionId: null }
      })
      useSessionStore.setState({ activeSessionId: null })
    })
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(true)

    // Spotlight turned off -> not dimmed
    await act(async () => useUIStore.setState({ spotlightMode: false }))
    expect(shell.classList.contains('app-shell--spotlight-sidebars')).toBe(false)

    // Blur variable tracks clamped spotlightBlur
    await act(async () => useUIStore.setState({ spotlightBlur: 3.4 }))
    expect(shell.style.getPropertyValue('--spotlight-blur')).toBe('3.4px')
    await act(async () => useUIStore.setState({ spotlightBlur: 9 }))
    expect(shell.style.getPropertyValue('--spotlight-blur')).toBe('6px')
  })
})
