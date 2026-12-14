import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Session } from '../types'
import type { WorkspaceCommand } from '../../../shared/session'
import { useUIStore, findLeaf, findLeafBySession, clearSessionFromTree } from './useUIStore'
import { useQuickNotesStore } from './useQuickNotesStore'
import { useQuickNotesDraftStore } from './useQuickNotesDraftStore'
import { disposeTerminal } from '../components/TerminalView'
import { getApi } from '../api/client'
import { useToastStore } from './useToastStore'

interface SessionState {
  sessions: Session[]
  activeSessionId: string | null
  loading: boolean
  pendingActions: Record<string, 'resume' | 'restart'>

  loadSessions: (projectId?: string) => Promise<boolean>
  createSession: (projectId: string, name: string, useMainRepo?: boolean, bypassPermissions?: boolean, remoteControl?: boolean, provider?: string, model?: string) => Promise<{ session: Session; error?: string } | { session: null; error: string }>
  createQuickTerminal: (sourceSessionId: string) => Promise<Session | null>
  killSession: (sessionId: string) => Promise<void>
  archiveSession: (sessionId: string) => Promise<void>
  deleteSession: (sessionId: string) => Promise<void>
  manageSession: (command: WorkspaceCommand) => Promise<void>
  restartSession: (sessionId: string) => Promise<void>
  resumeSession: (sessionId: string) => Promise<void>
  restoreSession: (sessionId: string) => Promise<void>
  landOnMain: (sessionId: string) => Promise<{ warning?: string }>
  pushBranch: (sessionId: string) => Promise<{ pushed: boolean; error?: string }>
  setActiveSession: (id: string) => void
  renameSession: (sessionId: string, name: string) => Promise<void>
  addLocalSession: (session: Session) => void
  updateSessionInStore: (id: string, updates: Partial<Session>) => void
}

// Project removal cascades in SQLite. Drop the matching live views in one
// update as well, without running worktree deletion for each session.
export function detachSessions(removed: Set<string>) {
  if (!removed.size) return
  const notes = useQuickNotesStore.getState()
  const panels = new Set(removed)
  for (const id of removed) {
    disposeTerminal(id)
    panels.add(`quicknotes:session:${id}`)
    if (notes.overlayParentId === id) notes.closeOverlay()
    if (notes.openNotePanels.has(id)) notes.removeNotePanel(id)
    if (notes.savedNotes.has(id)) notes.clearSaved(id)
  }
  let { splitRoot } = useUIStore.getState()
  if (splitRoot) {
    for (const id of panels) {
      if (findLeafBySession(splitRoot, id)) splitRoot = clearSessionFromTree(splitRoot, id)
    }
    useUIStore.setState({ splitRoot })
  }
  useSessionStore.setState(state => ({
    sessions: state.sessions.filter(s => !removed.has(s.id)),
    activeSessionId: state.activeSessionId && panels.has(state.activeSessionId) ? null : state.activeSessionId
  }))
}

async function clearDeletedSession(sessionId: string) {
  detachSessions(new Set([sessionId]))
  await useQuickNotesDraftStore.getState().remove(sessionId, 'session').catch(err => {
    console.error('[session-store] Notes cleanup failed:', err)
  })
}

export const useSessionStore = create<SessionState>()(
  persist((set, get) => ({
  sessions: [],
  activeSessionId: null,
  loading: false,
  pendingActions: {},

  loadSessions: async (projectId?: string) => {
    set({ loading: true })
    try {
      const sessions = await getApi().session.list(projectId)
      set({ sessions, loading: false })
      return true
    } catch (err) {
      console.error('[session-store] loadSessions failed:', err)
      set({ loading: false })
      return false
    }
  },

  createSession: async (projectId, name, useMainRepo?, bypassPermissions?, remoteControl?, provider?, model?) => {
    try {
      const session = await getApi().session.create(projectId, name, useMainRepo, bypassPermissions, remoteControl, provider, model)
      if (!session) return { session: null, error: 'No session returned' }
      set((state) => ({
        sessions: [session, ...state.sessions]
      }))
      const ui = useUIStore.getState()
      if (ui.focusModeSessionId) ui.exitFocusMode()
      if (ui.maximizedPanelId) ui.setFocusedPanel(ui.maximizedPanelId)
      get().setActiveSession(session.id)
      return { session }
    } catch (err: any) {
      console.error('[session-store] createSession failed:', err)
      return { session: null, error: err?.message || 'Failed to create session' }
    }
  },

  createQuickTerminal: async (sourceSessionId) => {
    try {
      const session = await getApi().session.createQuickTerminal(sourceSessionId)
      if (!session) return null
      set((state) => ({
        sessions: [session, ...state.sessions],
        activeSessionId: session.id
      }))
      return session
    } catch (err) {
      console.error('[session-store] createQuickTerminal failed:', err)
      return null
    }
  },

  killSession: async (sessionId) => {
    try {
      await getApi().session.kill(sessionId)
      get().updateSessionInStore(sessionId, { status: 'idle', pid: null })
    } catch (err) {
      console.error('[session-store] killSession failed:', err)
    }
  },

  archiveSession: async (sessionId) => {
    try {
      await getApi().session.archive(sessionId)
      get().updateSessionInStore(sessionId, { status: 'archived', pid: null })
    } catch (err) {
      console.error('[session-store] archiveSession failed:', err)
      throw err
    }
  },

  deleteSession: async (sessionId) => {
    try {
      await getApi().session.delete(sessionId)

      await clearDeletedSession(sessionId)
    } catch (err) {
      console.error('[session-store] deleteSession failed:', err)
      if (err instanceof Error && err.message.includes('The session was deleted, but workspace cleanup failed')) {
        await clearDeletedSession(sessionId)
      }
      throw err
    }
  },

  manageSession: async (command) => {
    const id = command.target.id
    try {
      const session = await getApi().session.manage(command)
      if (command.action === 'delete') {
        await clearDeletedSession(id)
      } else if (session) {
        get().updateSessionInStore(id, session)
        if (session.status === 'archived' && get().activeSessionId === id) set({ activeSessionId: null })
      } else {
        throw new Error('The session is no longer available.')
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('The session was deleted, but workspace cleanup failed')) {
        await clearDeletedSession(id)
      } else {
        // Another window may have started, renamed or removed the session.
        await get().loadSessions()
      }
      throw err
    }
  },

  restartSession: async (sessionId) => {
    set((state) => ({
      pendingActions: { ...state.pendingActions, [sessionId]: 'restart' }
    }))
    try {
      const session = await getApi().session.restart(sessionId)
      if (session) {
        set((state) => ({
          sessions: state.sessions.map((s) => s.id === sessionId ? session : s)
        }))
      }
    } catch (err) {
      console.error('[session-store] restartSession failed:', err)
    } finally {
      set((state) => {
        const next = { ...state.pendingActions }
        delete next[sessionId]
        return { pendingActions: next }
      })
    }
  },

  resumeSession: async (sessionId) => {
    set((state) => ({
      pendingActions: { ...state.pendingActions, [sessionId]: 'resume' }
    }))
    try {
      const session = await getApi().session.resume(sessionId)
      if (session) {
        set((state) => ({
          sessions: state.sessions.map((s) => s.id === sessionId ? session : s)
        }))
      }
    } catch (err: any) {
      console.error('[session-store] resumeSession failed:', err)
      const session = get().sessions.find((s) => s.id === sessionId)
      const message = err?.message || 'Unable to resume session'
      useToastStore.getState().addToast(
        session ? `Could not resume "${session.name}": ${message}` : message,
        'error'
      )
    } finally {
      set((state) => {
        const next = { ...state.pendingActions }
        delete next[sessionId]
        return { pendingActions: next }
      })
    }
  },

  restoreSession: async (sessionId) => {
    try {
      const session = await getApi().session.restore(sessionId)
      if (session) {
        set((state) => ({
          sessions: state.sessions.map((s) => s.id === sessionId ? session : s)
        }))
      }
    } catch (err) {
      console.error('[session-store] restoreSession failed:', err)
    }
  },

  landOnMain: async (sessionId) => {
    const result = await getApi().session.landOnMain(sessionId)
    await get().loadSessions()
    if (!result.landed) {
      throw new Error(result.error || 'Landing failed')
    }
    return { warning: result.warning }
  },

  pushBranch: async (sessionId) => {
    try {
      return await getApi().session.pushBranch(sessionId)
    } catch (err) {
      console.error('[session-store] pushBranch failed:', err)
      return { pushed: false, error: String(err) }
    }
  },

  setActiveSession: (id) => {
    const ui = useUIStore.getState()
    // The rail, split panes and keyboard can switch projects without a tree click.
    if ((ui.sidebarSelection?.type !== 'session' || ui.sidebarSelection.id !== id) &&
        get().sessions.some(s => s.id === id && !s.agentId && s.project_id)) {
      ui.setSidebarSelection({ type: 'session', id })
    }
    if (ui.splitRoot) {
      // If focused panel is empty — fill it
      if (ui.focusedPanelId) {
        const focused = findLeaf(ui.splitRoot, ui.focusedPanelId)
        if (focused && focused.sessionId === null) {
          ui.setPanelSession(ui.focusedPanelId, id)
          set({ activeSessionId: id })
          return
        }
      }
      // If session is already in a panel — focus that panel
      const existing = findLeafBySession(ui.splitRoot, id)
      if (existing) {
        useUIStore.setState({ focusedPanelId: existing.id })
        set({ activeSessionId: id })
        return
      }
      // Replace focused panel's session
      if (ui.focusedPanelId) {
        ui.setPanelSession(ui.focusedPanelId, id)
      }
    }
    set({ activeSessionId: id })
  },

  renameSession: async (sessionId, name) => {
    try {
      await getApi().session.rename(sessionId, name)
      set((state) => ({
        sessions: state.sessions.map((s) =>
          s.id === sessionId ? { ...s, name } : s
        )
      }))
    } catch (err) {
      console.error('[session-store] renameSession failed:', err)
    }
  },

  addLocalSession: (session) => {
    set((state) => ({
      sessions: [session, ...state.sessions],
      activeSessionId: session.id
    }))
  },

  updateSessionInStore: (id, updates) => {
    if (!get().sessions.some((session) => session.id === id)) return
    // Ended sessions show a placeholder, and resuming starts a fresh xterm.
    // Drop the old scrollback, DOM and IPC listeners as soon as the run ends.
    if (updates.status === 'idle' || updates.status === 'archived') disposeTerminal(id)
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, ...updates } : s
      )
    }))
  }
}),
  {
    name: 'sorcerer-session-store',
    partialize: (state) => ({
      activeSessionId: state.activeSessionId
    })
  })
)
