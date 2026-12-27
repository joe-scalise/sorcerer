import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { useSessionStore } from './useSessionStore'
import { useToastStore } from './useToastStore'
import type { SplitNode, SplitLeaf, SplitBranch } from '../types'
import { expandPanelLayout, type PanelExpansionDirection } from '../utils/expandPanelLayout'
import { balanceLayout, insertSplit, movePanel, pruneLayout, resizeSplit, type PanelDropZone } from '../utils/splitLayout'
import { isSafeTerminalWebUrl, openExternalTerminalUrl } from '../utils/terminalLinks'

type DialogType =
  | 'new-session'
  | 'add-project'
  | 'import-sessions'
  | 'delete-session'
  | 'archive-session'
  | 'land-session'
  | 'settings'
  | 'add-agent'
  | 'delete-agent'
  | 'edit-agent-mission'
  | 'move-project-group'
  | 'move-agent-group'
  | null

interface ContextMenu {
  x: number
  y: number
  type: 'project' | 'session' | 'agent' | 'quicknotes' | 'project-group' | 'projects-header' | 'agent-group' | 'agents-header'
  targetId: string
}

interface SidebarSelection {
  type: 'project' | 'project-group' | 'session'
  id: string
}

export const SIDEBAR_MIN = 200
export const SIDEBAR_DEFAULT = 260
export const SIDEBAR_MAX = 480

export function clampSidebarWidth(width: number, max = SIDEBAR_MAX): number {
  if (!Number.isFinite(width)) width = SIDEBAR_DEFAULT
  return Math.max(SIDEBAR_MIN, Math.min(max, Math.round(width)))
}
export const AGENT_PANE_MIN = 120
export const AGENT_PANE_DEFAULT = 240
export const SPOTLIGHT_BLUR_DEFAULT = 1.6
export const SPOTLIGHT_BLUR_MIN = 0
export const SPOTLIGHT_BLUR_MAX = 6

export function clampSpotlightBlur(value: number): number {
  if (!Number.isFinite(value)) return SPOTLIGHT_BLUR_DEFAULT
  const clamped = Math.max(SPOTLIGHT_BLUR_MIN, Math.min(SPOTLIGHT_BLUR_MAX, value))
  return Math.round(clamped * 10) / 10
}

interface UIState {
  workspaceTarget: { groupId?: string } | null
  openWorkspace: (groupId?: string) => void
  closeWorkspace: () => void

  activeDialog: DialogType
  dialogTargetId: string | null
  dialogClosing: boolean
  openDialog: (type: DialogType, targetId?: string) => void
  closeDialog: () => void

  contextMenu: ContextMenu | null
  openContextMenu: (menu: ContextMenu) => void
  closeContextMenu: () => void

  sidebarSelection: SidebarSelection | null
  setSidebarSelection: (selection: SidebarSelection | null) => void

  // Inline rename
  renamingId: string | null
  setRenamingId: (id: string | null) => void

  // Sidebar state (moved from session store)
  hasProjectLayout: boolean
  expandedProjects: Set<string>
  expandedSessions: Set<string>
  expandedGroups: Set<string>
  projectTopLevelOrder: string[]
  toggleProject: (id: string) => void
  toggleSession: (id: string) => void
  toggleGroup: (id: string) => void
  setProjectTopLevelOrder: (order: string[]) => void
  resetSidebarLayout: () => void
  setProjectsExpanded: (projectIds: string[], groupIds: string[], expanded: boolean) => void
  collapseAgents: (agentGroupIds: string[]) => void
  sidebarCollapsed: boolean
  sidebarHidden: boolean
  toggleSidebar: () => void
  toggleSidebarCollapse: () => void
  sidebarWidth: number
  setSidebarWidth: (width: number) => void
  agentPaneHeight: number
  setAgentPaneHeight: (height: number) => void
  searchQuery: string
  setSearchQuery: (query: string) => void
  searchOpen: boolean
  openSearch: () => void
  closeSearch: () => void

  // Split view (tree-based, limitless)
  splitRoot: SplitNode | null
  focusedPanelId: string | null
  maximizedPanelId: string | null
  focusModeSessionId: string | null
  spotlightMode: boolean
  spotlightBlur: number
  spotlightIncludeSidebars: boolean
  splitRight: (sessionId: string) => void
  splitDown: (sessionId: string) => void
  expandPanel: (panelId: string, direction: PanelExpansionDirection) => void
  movePanel: (sourcePanelId: string, targetPanelId: string, zone: PanelDropZone) => void
  closePanel: (panelId: string) => void
  closeSplit: () => void
  setSplitRatio: (nodeId: string, ratio: number | null) => void
  balanceLayout: () => void
  setFocusedPanel: (panelId: string) => void
  setPanelSession: (panelId: string, sessionId: string | null) => void
  toggleMaximizePanel: (panelId: string) => void
  unmaximizePanel: () => void
  toggleSpotlightMode: () => void
  setSpotlightMode: (enabled: boolean) => void
  setSpotlightBlur: (blur: number) => void
  setSpotlightIncludeSidebars: (enabled: boolean) => void
  enterFocusMode: (sessionId: string) => void
  exitFocusMode: () => void

  // Remote control — sessions being viewed remotely
  remoteSessionIds: Set<string>
  setRemoteSessionIds: (ids: string[]) => void

  // Popped-out sessions — running in separate windows
  poppedOutSessionIds: Set<string>
  addPoppedOut: (id: string) => void
  removePoppedOut: (id: string) => void

  // Display preferences
  groupShadows: boolean
  setGroupShadows: (enabled: boolean) => void
  showProviderBadges: boolean
  setShowProviderBadges: (v: boolean) => void

  // External terminal links
  confirmExternalLinks: boolean
  setConfirmExternalLinks: (confirm: boolean) => void
  pendingExternalLink: string | null
  requestOpenExternalLink: (url: string) => void
  clearPendingExternalLink: () => void
}

// --- Split tree helpers ---

let splitIdCounter = 0
function nextSplitId(): string { return 'sp_' + (++splitIdCounter) }

function syncSplitIdCounter(node: SplitNode | null): void {
  if (!node) return

  let maxId = splitIdCounter
  const visit = (current: SplitNode) => {
    const match = current.id.match(/^sp_(\d+)$/)
    if (match) {
      maxId = Math.max(maxId, Number(match[1]))
    }
    if (current.type === 'split') {
      visit(current.children[0])
      visit(current.children[1])
    }
  }

  visit(node)
  splitIdCounter = Math.max(splitIdCounter, maxId)
}

export function findLeaf(node: SplitNode, leafId: string): SplitLeaf | null {
  if (node.type === 'leaf') return node.id === leafId ? node : null
  return findLeaf(node.children[0], leafId) || findLeaf(node.children[1], leafId)
}

export function findLeafBySession(node: SplitNode, sessionId: string): SplitLeaf | null {
  if (node.type === 'leaf') return node.sessionId === sessionId ? node : null
  return findLeafBySession(node.children[0], sessionId) || findLeafBySession(node.children[1], sessionId)
}

export function getAllSessionIds(node: SplitNode): string[] {
  if (node.type === 'leaf') return node.sessionId ? [node.sessionId] : []
  return getAllSessionIds(node.children[0]).concat(getAllSessionIds(node.children[1]))
}

export function getFirstLeaf(node: SplitNode): SplitLeaf {
  if (node.type === 'leaf') return node
  return getFirstLeaf(node.children[0])
}

function splitPanel(state: UIState, direction: SplitBranch['direction'], sessionId: string): Partial<UIState> {
  syncSplitIdCounter(state.splitRoot)
  const root: SplitNode = state.splitRoot ?? {
    type: 'leaf', id: nextSplitId(), sessionId: useSessionStore.getState().activeSessionId
  }
  const focused = root.type === 'leaf' ? root : state.focusedPanelId && findLeaf(root, state.focusedPanelId)
  if (!focused) return state

  const newLeaf: SplitLeaf = {
    type: 'leaf', id: nextSplitId(), sessionId: focused.sessionId === sessionId ? null : sessionId
  }
  return {
    splitRoot: insertSplit(root, focused.id, direction, newLeaf, nextSplitId()),
    focusedPanelId: newLeaf.sessionId === null ? newLeaf.id : focused.id,
    maximizedPanelId: null
  }
}

function updateLeafSession(node: SplitNode, leafId: string, sessionId: string | null): SplitNode {
  if (node.type === 'leaf' && node.id === leafId) {
    return { ...node, sessionId }
  }
  if (node.type === 'leaf') return node
  return {
    ...node,
    children: [
      updateLeafSession(node.children[0], leafId, sessionId),
      updateLeafSession(node.children[1], leafId, sessionId)
    ]
  }
}

function assignLeafSession(node: SplitNode, leafId: string, sessionId: string | null): SplitNode {
  if (sessionId === null) {
    return updateLeafSession(node, leafId, null)
  }

  const clearedTree = clearSessionFromTree(node, sessionId)
  return updateLeafSession(clearedTree, leafId, sessionId)
}

export function clearSessionFromTree(node: SplitNode, sessionId: string): SplitNode {
  if (node.type === 'leaf') {
    return node.sessionId === sessionId ? { ...node, sessionId: null } : node
  }
  return {
    ...node,
    children: [
      clearSessionFromTree(node.children[0], sessionId),
      clearSessionFromTree(node.children[1], sessionId)
    ]
  }
}

// Custom storage to handle Set serialization for persist middleware
const setStorage = {
  getItem: (name: string) => {
    const raw = localStorage.getItem(name)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed.state) {
      parsed.state.sidebarWidth = clampSidebarWidth(parsed.state.sidebarWidth)
      if (parsed.state.spotlightBlur !== undefined) {
        parsed.state.spotlightBlur = clampSpotlightBlur(parsed.state.spotlightBlur)
      }
      if (typeof parsed.state.confirmExternalLinks !== 'boolean') {
        parsed.state.confirmExternalLinks = true
      }
      if (Array.isArray(parsed.state.expandedProjects)) {
        const s = new Set<string>()
        for (const v of parsed.state.expandedProjects) s.add(v)
        parsed.state.expandedProjects = s
      }
      if (Array.isArray(parsed.state.expandedSessions)) {
        const s = new Set<string>()
        for (const v of parsed.state.expandedSessions) s.add(v)
        parsed.state.expandedSessions = s
      }
      if (Array.isArray(parsed.state.expandedGroups)) {
        const s = new Set<string>()
        for (const v of parsed.state.expandedGroups) s.add(v)
        parsed.state.expandedGroups = s
      }
      if (Array.isArray(parsed.state.poppedOutSessionIds)) {
        const s = new Set<string>()
        for (const v of parsed.state.poppedOutSessionIds) s.add(v)
        parsed.state.poppedOutSessionIds = s
      }
    }
    return parsed
  },
  setItem: (name: string, value: unknown) => {
    const v = value as { state: Record<string, unknown> }
    const state = { ...v.state }
    if (state.expandedProjects instanceof Set) {
      state.expandedProjects = Array.from(state.expandedProjects as Set<string>)
    }
    if (state.expandedSessions instanceof Set) {
      state.expandedSessions = Array.from(state.expandedSessions as Set<string>)
    }
    if (state.expandedGroups instanceof Set) {
      state.expandedGroups = Array.from(state.expandedGroups as Set<string>)
    }
    if (state.poppedOutSessionIds instanceof Set) {
      state.poppedOutSessionIds = Array.from(state.poppedOutSessionIds as Set<string>)
    }
    localStorage.setItem(name, JSON.stringify({ ...v, state }))
  },
  removeItem: (name: string) => localStorage.removeItem(name)
}

// --- Store ---

let dialogCloseTimer: ReturnType<typeof setTimeout> | undefined

export const useUIStore = create<UIState>()(
  persist(
    (set, get) => ({
      workspaceTarget: null,
      openWorkspace: (groupId) => set({ workspaceTarget: { groupId }, searchOpen: false, searchQuery: '' }),
      closeWorkspace: () => set({ workspaceTarget: null }),
      activeDialog: null,
      dialogTargetId: null,
      dialogClosing: false,
      openDialog: (type, targetId) => {
        // A previous dialog's exit animation must never dismiss its replacement.
        clearTimeout(dialogCloseTimer)
        dialogCloseTimer = undefined
        set({
          activeDialog: type,
          dialogTargetId: targetId ?? null,
          dialogClosing: false,
          contextMenu: null
        })
      },
      closeDialog: () => {
        const { activeDialog, dialogClosing } = get()
        if (!activeDialog || dialogClosing) return
        dialogCloseTimer = setTimeout(() => {
          dialogCloseTimer = undefined
          set({ activeDialog: null, dialogTargetId: null, dialogClosing: false })
        }, 150)
        set({ dialogClosing: true })
      },

      contextMenu: null,
      openContextMenu: (menu) => set({ contextMenu: menu }),
      closeContextMenu: () => set({ contextMenu: null }),

      sidebarSelection: null,
      setSidebarSelection: (selection) => set({ sidebarSelection: selection }),

      // Inline rename
      renamingId: null,
      setRenamingId: (id) => set({ renamingId: id }),

      // Sidebar state
      hasProjectLayout: false,
      expandedProjects: new Set<string>(),
      expandedSessions: new Set<string>(),
      expandedGroups: new Set<string>(),
      projectTopLevelOrder: [],

      toggleProject: (id) =>
        set((state) => {
          const next = new Set(state.expandedProjects)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return { expandedProjects: next, hasProjectLayout: true }
        }),

      toggleGroup: (id) =>
        set((state) => {
          const next = new Set(state.expandedGroups)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return { expandedGroups: next }
        }),

      setProjectTopLevelOrder: (order) => set({ projectTopLevelOrder: order }),

      resetSidebarLayout: () => set({
        hasProjectLayout: false,
        expandedProjects: new Set<string>(),
        expandedSessions: new Set<string>(),
        expandedGroups: new Set<string>(),
        projectTopLevelOrder: [],
        sidebarCollapsed: false,
        sidebarHidden: false,
        sidebarWidth: SIDEBAR_DEFAULT,
        agentPaneHeight: AGENT_PANE_DEFAULT,
        searchQuery: '',
        searchOpen: false,
        sidebarSelection: null
      }),

      setProjectsExpanded: (projectIds, groupIds, expanded) =>
        set((state) => {
          const nextProjects = new Set(state.expandedProjects)
          const nextGroups = new Set(state.expandedGroups)
          for (const id of projectIds) expanded ? nextProjects.add(id) : nextProjects.delete(id)
          for (const id of groupIds) expanded ? nextGroups.add(id) : nextGroups.delete(id)
          return {
            hasProjectLayout: true,
            expandedProjects: nextProjects,
            expandedGroups: nextGroups,
            expandedSessions: expanded ? state.expandedSessions : new Set<string>()
          }
        }),

      collapseAgents: (agentGroupIds) =>
        set((state) => {
          const nextGroups = new Set(state.expandedGroups)
          for (const id of agentGroupIds) nextGroups.delete(id)
          return { expandedGroups: nextGroups }
        }),

      toggleSession: (id) =>
        set((state) => {
          const next = new Set(state.expandedSessions)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return { expandedSessions: next }
        }),

      searchQuery: '',
      setSearchQuery: (query) => set({ searchQuery: query, ...(query ? { searchOpen: true } : {}) }),
      searchOpen: false,
      openSearch: () => set({ searchOpen: true, sidebarCollapsed: false, sidebarHidden: false, focusModeSessionId: null }),
      closeSearch: () => set({ searchOpen: false, searchQuery: '' }),

      sidebarCollapsed: false,
      sidebarHidden: false,
      toggleSidebar: () => set((state) => {
        if (!state.sidebarCollapsed && !state.sidebarHidden) {
          // expanded → collapsed
          return { sidebarCollapsed: true, sidebarHidden: false }
        } else if (state.sidebarCollapsed && !state.sidebarHidden) {
          // collapsed → hidden
          return { sidebarCollapsed: true, sidebarHidden: true }
        } else {
          // hidden → expanded
          return { sidebarCollapsed: false, sidebarHidden: false }
        }
      }),
      toggleSidebarCollapse: () => set((state) => ({
        sidebarCollapsed: !state.sidebarCollapsed,
        sidebarHidden: false
      })),

      sidebarWidth: SIDEBAR_DEFAULT,
      setSidebarWidth: (width) => set({
        sidebarWidth: clampSidebarWidth(width)
      }),
      agentPaneHeight: AGENT_PANE_DEFAULT,
      setAgentPaneHeight: (height) => set({
        agentPaneHeight: Math.max(AGENT_PANE_MIN, height)
      }),

      // Split view
      splitRoot: null,
      focusedPanelId: null,
      maximizedPanelId: null,
      focusModeSessionId: null,
      spotlightMode: true,
      spotlightBlur: SPOTLIGHT_BLUR_DEFAULT,
      spotlightIncludeSidebars: false,

      splitRight: (sessionId) => set(state => splitPanel(state, 'horizontal', sessionId)),
      splitDown: (sessionId) => set(state => splitPanel(state, 'vertical', sessionId)),

      balanceLayout: () => {
        const { splitRoot } = get()
        if (splitRoot) set({ splitRoot: balanceLayout(splitRoot), maximizedPanelId: null })
      },

      expandPanel: (panelId, direction) => {
        const state = get()
        if (!state.splitRoot) return
        const expanded = expandPanelLayout(state.splitRoot, panelId, direction)
        if (expanded === state.splitRoot) return
        set({ splitRoot: expanded, focusedPanelId: panelId, maximizedPanelId: null })
      },

      movePanel: (sourcePanelId, targetPanelId, zone) => {
        const state = get()
        if (!state.splitRoot) return
        syncSplitIdCounter(state.splitRoot)
        const sourceLeaf = findLeaf(state.splitRoot, sourcePanelId)
        if (!sourceLeaf) return
        const next = movePanel(state.splitRoot, sourcePanelId, targetPanelId, zone, nextSplitId())
        if (next === state.splitRoot) return
        set({ splitRoot: next, focusedPanelId: sourcePanelId, maximizedPanelId: null })
        if (sourceLeaf.sessionId !== null) {
          useSessionStore.getState().setActiveSession(sourceLeaf.sessionId)
        }
      },

      closePanel: (panelId) => {
        const state = get()
        if (!state.splitRoot) return
        const panel = findLeaf(state.splitRoot, panelId)
        const clearFocusMode = panel?.sessionId && state.focusModeSessionId === panel.sessionId ? null : state.focusModeSessionId

        const clearMaximized = state.maximizedPanelId === panelId ? null : state.maximizedPanelId
        const result = pruneLayout(state.splitRoot, leaf => leaf.id !== panelId)
        if (!result || result.type === 'leaf') {
          set({ splitRoot: null, focusedPanelId: null, maximizedPanelId: null, focusModeSessionId: clearFocusMode })
          if (result?.sessionId) {
            useSessionStore.getState().setActiveSession(result.sessionId)
          } else {
            useSessionStore.setState({ activeSessionId: null })
          }
        } else {
          const next = state.focusedPanelId === panelId ? getFirstLeaf(result) : null
          set({ splitRoot: result, focusedPanelId: next?.id ?? state.focusedPanelId, maximizedPanelId: clearMaximized, focusModeSessionId: clearFocusMode })
          if (next?.sessionId) useSessionStore.getState().setActiveSession(next.sessionId)
        }
      },

      closeSplit: () => set({ splitRoot: null, focusedPanelId: null, maximizedPanelId: null }),

      setSplitRatio: (nodeId, ratio) => {
        const state = get()
        if (!state.splitRoot) return
        const splitRoot = resizeSplit(state.splitRoot, nodeId, ratio)
        if (splitRoot !== state.splitRoot) set({ splitRoot })
      },

      setFocusedPanel: (panelId) => set({ focusedPanelId: panelId }),

      setPanelSession: (panelId, sessionId) => {
        const state = get()
        if (!state.splitRoot) return
        set({ splitRoot: assignLeafSession(state.splitRoot, panelId, sessionId) })
      },

      toggleMaximizePanel: (panelId) => {
        const state = get()
        set({
          maximizedPanelId: state.maximizedPanelId === panelId ? null : panelId
        })
      },

      unmaximizePanel: () => set({ maximizedPanelId: null }),
      toggleSpotlightMode: () => set((state) => ({ spotlightMode: !state.spotlightMode })),
      setSpotlightMode: (enabled) => set({ spotlightMode: enabled }),
      setSpotlightBlur: (blur) => set({ spotlightBlur: clampSpotlightBlur(blur) }),
      setSpotlightIncludeSidebars: (enabled) => set({ spotlightIncludeSidebars: enabled }),
      enterFocusMode: (sessionId) => set({ focusModeSessionId: sessionId, maximizedPanelId: null }),
      exitFocusMode: () => set({ focusModeSessionId: null }),

      remoteSessionIds: new Set(),
      setRemoteSessionIds: (ids) => set((state) => {
        const next = new Set(ids)
        if (state.remoteSessionIds.size === next.size) {
          let unchanged = true
          for (const id of next) {
            if (!state.remoteSessionIds.has(id)) {
              unchanged = false
              break
            }
          }
          if (unchanged) return state
        }
        return { remoteSessionIds: next }
      }),

      poppedOutSessionIds: new Set(),
      addPoppedOut: (id) => set((state) => {
        const next = new Set(state.poppedOutSessionIds)
        next.add(id)
        return { poppedOutSessionIds: next }
      }),
      removePoppedOut: (id) => set((state) => {
        const next = new Set(state.poppedOutSessionIds)
        next.delete(id)
        return { poppedOutSessionIds: next }
      }),

      groupShadows: false,
      setGroupShadows: (groupShadows) => set({ groupShadows }),
      showProviderBadges: true,
      setShowProviderBadges: (v) => set({ showProviderBadges: v }),

      confirmExternalLinks: true,
      setConfirmExternalLinks: (confirmExternalLinks) => set({ confirmExternalLinks }),
      pendingExternalLink: null,
      requestOpenExternalLink: (url) => {
        if (!isSafeTerminalWebUrl(url)) {
          useToastStore.getState().addToast('Blocked unsafe link URL. Only HTTP and HTTPS links can be opened.', 'error')
          return
        }
        if (!get().confirmExternalLinks) {
          void openExternalTerminalUrl(url).catch((err) => {
            useToastStore.getState().addToast(
              err instanceof Error ? `Failed to open link: ${err.message}` : 'Failed to open link.',
              'error'
            )
          })
          return
        }
        set({ pendingExternalLink: url })
      },
      clearPendingExternalLink: () => set({ pendingExternalLink: null })
    }),
    {
      name: 'sorcerer-ui-store',
      version: 1,
      storage: setStorage,
      migrate: (persistedState, version) => {
        const state = (persistedState && typeof persistedState === 'object')
          ? { ...(persistedState as Record<string, unknown>) }
          : {}
        if (version < 1) {
          state.spotlightMode = true
          state.spotlightBlur = SPOTLIGHT_BLUR_DEFAULT
          state.spotlightIncludeSidebars = false
        }
        if (typeof state.confirmExternalLinks !== 'boolean') {
          state.confirmExternalLinks = true
        }
        return state as unknown as UIState
      },
      partialize: (state) => ({
        hasProjectLayout: state.hasProjectLayout,
        expandedProjects: state.expandedProjects,
        expandedSessions: state.expandedSessions,
        expandedGroups: state.expandedGroups,
        projectTopLevelOrder: state.projectTopLevelOrder,
        sidebarCollapsed: state.sidebarCollapsed,
        sidebarWidth: state.sidebarWidth,
        agentPaneHeight: state.agentPaneHeight,
        groupShadows: state.groupShadows,
        showProviderBadges: state.showProviderBadges,
        sidebarSelection: state.sidebarSelection,
        splitRoot: state.splitRoot,
        focusedPanelId: state.focusedPanelId,
        maximizedPanelId: state.maximizedPanelId,
        spotlightMode: state.spotlightMode,
        spotlightBlur: state.spotlightBlur,
        spotlightIncludeSidebars: state.spotlightIncludeSidebars,
        poppedOutSessionIds: state.poppedOutSessionIds,
        confirmExternalLinks: state.confirmExternalLinks
      })
    }
  )
)
