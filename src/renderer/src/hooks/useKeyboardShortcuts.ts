import { searchWorkspace } from '../utils/workspaceSearch'
import { sidebarDialogShortcut } from '../utils/sidebarShortcuts'
import { useEffect } from 'react'
import { getFeatures } from '../features'
import { useUIStore } from '../stores/useUIStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { useProjectStore } from '../stores/useProjectStore'
import { findLeaf } from '../stores/useUIStore'
import { useQuickNotesStore } from '../stores/useQuickNotesStore'
import { useToastStore } from '../stores/useToastStore'
import { focusTerminal } from '../components/TerminalView'
import { useInboxStore } from '../stores/useInboxStore'

/** Refocus the active session's terminal */
function focusActiveTerminal(): void {
  const id = useSessionStore.getState().activeSessionId
  if (id) requestAnimationFrame(() => focusTerminal(id))
}

function closeActivePanel(): boolean {
  const ui = useUIStore.getState()
  const { sessions, activeSessionId, deleteSession } = useSessionStore.getState()

  if (ui.splitRoot && ui.focusedPanelId) {
    const focusedLeaf = findLeaf(ui.splitRoot, ui.focusedPanelId)
    if (!focusedLeaf) return false

    if (focusedLeaf.sessionId?.startsWith('quicknotes:')) {
      const [, , parentId] = focusedLeaf.sessionId.split(':')
      if (parentId) useQuickNotesStore.getState().removeNotePanel(parentId)
    }

    const focusedSession = focusedLeaf.sessionId
      ? sessions.find((session) => session.id === focusedLeaf.sessionId)
      : undefined

    if (focusedSession?.type === 'quick-terminal') {
      void deleteSession(focusedSession.id).catch(() => {
        useToastStore.getState().addToast('Could not close the terminal. Please try again.', 'error')
      })
      return true
    }

    ui.closePanel(ui.focusedPanelId)
    return true
  }

  if (!activeSessionId) return false

  if (activeSessionId.startsWith('quicknotes:')) {
    const [, , parentId] = activeSessionId.split(':')
    if (parentId) useQuickNotesStore.getState().removeNotePanel(parentId)
  }

  const activeSession = sessions.find((session) => session.id === activeSessionId)
  if (activeSession?.type === 'quick-terminal') {
    void deleteSession(activeSession.id).catch(() => {
      useToastStore.getState().addToast('Could not close the terminal. Please try again.', 'error')
    })
    return true
  }

  useSessionStore.setState({ activeSessionId: null })
  return true
}

/**
 * Build a flat ordered list of navigable session/agent IDs matching sidebar order:
 * ungrouped agents → grouped agents → projects with their visible sessions.
 */
function getNavigableIds(): string[] {
  const { agents, groups } = getFeatures().standaloneAgents
    ? useAgentStore.getState()
    : { agents: [], groups: [] }
  const { projects, groups: projectGroups } = useProjectStore.getState()
  const { sessions } = useSessionStore.getState()
  const { searchQuery, expandedGroups } = useUIStore.getState()

  const query = searchQuery.toLowerCase().trim()
  const ids: string[] = []

  if (query) {
    return searchWorkspace(query, projects, sessions, agents, projectGroups, groups)
      .filter(item => (item.type === 'session' || item.type === 'agent') && item.status !== 'archived')
      .map(item => item.id)
  }

  const ungrouped = agents.filter((a) => !a.group_id)
  ungrouped.forEach((a) => ids.push(a.id))

  for (const group of groups) {
    if (!expandedGroups.has(group.id)) continue
    const groupAgents = agents.filter((a) => a.group_id === group.id)
    groupAgents.forEach((a) => ids.push(a.id))
  }

  // Projects + sessions (same order as ProjectTree)
  for (const project of projects) {
    const projectSessions = sessions.filter((s) => s.project_id === project.id && s.status !== 'deleted' && s.status !== 'archived' && (getFeatures().standaloneAgents || !s.agentId))
    projectSessions.forEach((s) => ids.push(s.id))
  }

  return ids
}

export function useKeyboardShortcuts() {
  const { openDialog, activeDialog } = useUIStore()

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Don't fire shortcuts when a dialog is open
      if (e.isComposing || activeDialog || useUIStore.getState().contextMenu || e.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) return

      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'i') {
        if (!useInboxStore.getState().enabled) return
        e.preventDefault()
        useInboxStore.getState().openCapture()
        return
      }
      // Companion panel controls own their keys; Escape here must never close a terminal.
      if ((e.target as HTMLElement | null)?.closest?.('[data-inbox], [data-right-panel]')) return

      // Ctrl+Alt+↑ / Ctrl+Alt+↓ — navigate sessions/agents.
      // Alt+↑/↓ belongs to terminal applications, including Codex questions.
      if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey &&
          (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault()
        const ids = getNavigableIds()
        if (ids.length === 0) return
        const { activeSessionId, setActiveSession } = useSessionStore.getState()
        const currentIndex = activeSessionId ? ids.indexOf(activeSessionId) : -1
        let nextIndex: number
        if (e.key === 'ArrowDown') {
          nextIndex = currentIndex < ids.length - 1 ? currentIndex + 1 : 0
        } else {
          nextIndex = currentIndex > 0 ? currentIndex - 1 : ids.length - 1
        }
        setActiveSession(ids[nextIndex])
      }

      // Ctrl+K — reveal the sidebar search, or refocus it if already open
      if (e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.key === 'k') {
        e.preventDefault()
        useUIStore.getState().openSearch()
        const searchInput = document.querySelector('.search-input') as HTMLInputElement | null
        searchInput?.focus()
      }

      // Ctrl+B — cycle sidebar (expanded → collapsed → hidden → expanded)
      if (e.ctrlKey && e.key === 'b') {
        e.preventDefault()
        useUIStore.getState().toggleSidebar()
      }

      const dialog = sidebarDialogShortcut(e)
      if (dialog) {
        e.preventDefault()
        openDialog(dialog === 'new-session' && !useProjectStore.getState().projects.length ? 'add-project' : dialog)
      }

      // Ctrl+Shift+N — toggle Quick Notes overlay
      if (e.ctrlKey && e.shiftKey && e.key === 'N') {
        e.preventDefault()
        const sessionId = useSessionStore.getState().activeSessionId
        if (!sessionId) return
        const isAgent = useAgentStore.getState().agents.some((a) => a.id === sessionId)
        useQuickNotesStore.getState().toggleOverlay(sessionId, isAgent ? 'agent' : 'session')
      }

      // Ctrl+\ — split right
      if (e.ctrlKey && !e.shiftKey && e.key === '\\') {
        e.preventDefault()
        const sessionId = useSessionStore.getState().activeSessionId
        if (sessionId) {
          useUIStore.getState().splitRight(sessionId)
        }
      }

      // Ctrl+Shift+\ — split down
      if (e.ctrlKey && e.shiftKey && e.key === '|') {
        e.preventDefault()
        const sessionId = useSessionStore.getState().activeSessionId
        if (sessionId) {
          useUIStore.getState().splitDown(sessionId)
        }
      }

      // Ctrl+W — close focused panel (only in split mode)
      if (e.ctrlKey && e.key === 'w') {
        const { splitRoot, focusedPanelId, closePanel } = useUIStore.getState()
        if (splitRoot && focusedPanelId) {
          e.preventDefault()
          closePanel(focusedPanelId)
        }
      }

      // Ctrl+Shift+M — toggle maximize on focused panel
      if (e.ctrlKey && e.shiftKey && e.key === 'M') {
        e.preventDefault()
        const { splitRoot, focusedPanelId, toggleMaximizePanel } = useUIStore.getState()
        if (splitRoot && focusedPanelId) {
          toggleMaximizePanel(focusedPanelId)
        }
      }

      // Escape — clear search, exit focus mode, unmaximize, close panel, or refocus terminal
      if (e.key === 'Escape') {
        // Escape belongs to terminal applications and editors while they have focus.
        const target = e.target as HTMLElement | null
        if (target?.closest('.xterm, textarea, [contenteditable="true"], input:not(.search-input)')) return
        const searchInput = document.querySelector('.search-input') as HTMLInputElement | null
        if (document.activeElement === searchInput || target?.closest('.search-container')) {
          e.preventDefault()
          const { searchQuery, setSearchQuery, closeSearch } = useUIStore.getState()
          if (searchQuery) {
            setSearchQuery('')
            searchInput?.focus()
          } else {
            closeSearch()
            focusActiveTerminal()
          }
        } else {
          const { focusModeSessionId, exitFocusMode, maximizedPanelId, unmaximizePanel, spotlightMode, setSpotlightMode } = useUIStore.getState()
          if (focusModeSessionId) {
            exitFocusMode()
          } else if (spotlightMode) {
            setSpotlightMode(false)
          } else if (maximizedPanelId) {
            unmaximizePanel()
          } else if (closeActivePanel()) {
            return
          } else {
            focusActiveTerminal()
          }
        }
      }
    }

    // Handle workspace shortcuts before xterm converts them into terminal input.
    // This listener lives only in windows that can actually open the dialogs.
    const captureShortcut = (event: KeyboardEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('.xterm')) return
      if (!(event.key === 'k' && event.ctrlKey) && !sidebarDialogShortcut(event)) return
      handler(event)
      if (event.defaultPrevented) event.stopPropagation()
    }
    window.addEventListener('keydown', captureShortcut, true)
    window.addEventListener('keydown', handler)
    return () => {
      window.removeEventListener('keydown', captureShortcut, true)
      window.removeEventListener('keydown', handler)
    }
  }, [openDialog, activeDialog])
}
