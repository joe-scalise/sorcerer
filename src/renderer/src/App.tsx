import { useEffect, useState, useCallback, useRef, type CSSProperties } from 'react'
import { getApi } from './api/client'
import { Sidebar } from './components/Sidebar'
import { RightCompanionPanel } from './components/RightCompanionPanel'
import { MainContent } from './components/MainContent'
import { ContextMenu } from './components/ContextMenu'
import { ToastContainer } from './components/Toast'
import { NewSessionDialog } from './components/dialogs/NewSessionDialog'
import { AddProjectDialog } from './components/dialogs/AddProjectDialog'
import { ImportSessionsDialog } from './components/dialogs/ImportSessionsDialog'
import { DeleteDialog } from './components/dialogs/DeleteDialog'
import { LandDialog } from './components/dialogs/LandDialog'
import { ArchiveDialog } from './components/dialogs/ArchiveDialog'
import { SettingsDialog } from './components/dialogs/SettingsDialog'
import { AddAgentDialog } from './components/dialogs/AddAgentDialog'
import { DeleteAgentDialog } from './components/dialogs/DeleteAgentDialog'
import { QuickNotesOverlay } from './components/QuickNotesOverlay'
import { EditMissionDialog } from './components/dialogs/EditMissionDialog'
import { BriefingPanel } from './components/BriefingPanel'
import { MoveToGroupDialog } from './components/dialogs/MoveToGroupDialog'
import { ExternalLinkDialog } from './components/dialogs/ExternalLinkDialog'
import { useKeyboardShortcuts } from './hooks/useKeyboardShortcuts'
import { useProjectStore } from './stores/useProjectStore'
import { useSessionStore } from './stores/useSessionStore'
import { useAgentStore } from './stores/useAgentStore'
import { getFeatures } from './features'
import { useWorkspaceRestore } from './hooks/useWorkspaceRestore'
import { useTeamStore } from './stores/useTeamStore'
import { useQuickNotesStore } from './stores/useQuickNotesStore'
import { useToastStore } from './stores/useToastStore'
import { clampSpotlightBlur, useUIStore } from './stores/useUIStore'
import { useRightPanelStore } from './stores/useRightPanelStore'
import { useAnimationSettings } from './hooks/useAnimationSettings'
import { AsciiBolt } from './components/EmptyWindow'
import { ParticleCanvas } from './components/ParticleCanvas'

export function App() {
  useKeyboardShortcuts()
  const [briefingOpen, setBriefingOpen] = useState(false)
  const workspace = useWorkspaceRestore()
  const { emptyAnimation } = useAnimationSettings()
  const closeBriefing = useCallback(() => setBriefingOpen(false), [])
  const activeDialog = useUIStore((s) => s.activeDialog)
  const spotlightMode = useUIStore((s) => s.spotlightMode)
  const spotlightBlur = useUIStore((s) => s.spotlightBlur)
  const spotlightIncludeSidebars = useUIStore((s) => s.spotlightIncludeSidebars)
  const splitRoot = useUIStore((s) => s.splitRoot)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const dimSidebars = spotlightMode && spotlightIncludeSidebars && !activeDialog && Boolean(splitRoot || activeSessionId)
  const briefingConfigRef = useRef({ autoIdle: false, idleMinutes: 15, provider: 'anthropic' })
  const needsResumeRefresh = useSessionStore((s) => s.sessions.some((session) =>
    session.type !== 'quick-terminal' &&
    session.provider === 'codex' &&
    (
      session.resume_status === 'launching' ||
      (session.status === 'active' && !session.provider_session_id)
    )
  ))

  useEffect(() => {
    if (!needsResumeRefresh) return

    let cancelled = false
    const refresh = async () => {
      await useSessionStore.getState().loadSessions()
      if (!cancelled) timer = window.setTimeout(refresh, 3000)
    }
    let timer = window.setTimeout(refresh, 3000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [needsResumeRefresh])

  useEffect(() => {
    if (workspace.status !== 'ready') return
    // Teams auto-link against the session inventory.
    void useTeamStore.getState().loadTeams().then(() => {
      const { sessions } = useSessionStore.getState()
      const { expandedSessions } = useUIStore.getState()
      const next = new Set(expandedSessions)
      for (const session of sessions) {
        if (session.team_name) next.add(session.id)
      }
      if (next.size !== expandedSessions.size) useUIStore.setState({ expandedSessions: next })
    })
  }, [workspace.status])

  useEffect(() => {
    // Set platform class on <html> for OS-specific CSS (e.g. macOS traffic lights)
    const platform = getApi().system.platform
    if (platform) document.documentElement.dataset.platform = platform

    const { loadProjects, loadGroups } = useProjectStore.getState()
    const { loadAgentGroups } = useAgentStore.getState()
    const { loadTeams, loadTasks } = useTeamStore.getState()

    // Load all data on mount
    const agentGroupsPromise = (getFeatures().standaloneAgents ? loadAgentGroups() : Promise.resolve()).then(() => {
      const agentGroups = useAgentStore.getState().groups
      const { expandedGroups } = useUIStore.getState()
      // Auto-expand agent groups on first load (if no groups are expanded yet)
      if (agentGroups.length > 0) {
        const expanded = new Set(expandedGroups)
        let added = false
        for (const g of agentGroups) {
          if (!expanded.has(g.id)) { expanded.add(g.id); added = true }
        }
        if (added) useUIStore.setState({ expandedGroups: expanded })
      }
    })
    const groupsPromise = loadGroups().then(() => {
      // Auto-expand all groups on first load
      const groups = useProjectStore.getState().groups
      const { expandedGroups, hasProjectLayout } = useUIStore.getState()
      if (!hasProjectLayout && expandedGroups.size === 0 && groups.length > 0) {
        const expanded = new Set<string>()
        for (const g of groups) expanded.add(g.id)
        useUIStore.setState({ expandedGroups: expanded })
      }
    })
    const quickNotesPromise = useQuickNotesStore.getState().loadNotePanels()
    const projectsPromise = loadProjects().then(() => {
      // Auto-expand all projects on first load
      const projects = useProjectStore.getState().projects
      const { expandedProjects, hasProjectLayout } = useUIStore.getState()
      if (!hasProjectLayout && expandedProjects.size === 0 && projects.length > 0) {
        const expanded = new Set<string>()
        for (const p of projects) expanded.add(p.id)
        useUIStore.setState({ expandedProjects: expanded })
      }
    })
    void Promise.all([agentGroupsPromise, groupsPromise, quickNotesPromise, projectsPromise]).catch((error) => {
      console.error('Could not load sidebar metadata:', error)
    })

    // Subscribe to file watcher for team/task updates
    const unsub = getApi().teams.onUpdate((data: any) => {
      if (data.type === 'teams') {
        loadTeams()
      } else if (data.type === 'tasks' && data.teamName) {
        loadTasks(data.teamName)
      }
    })

    // Subscribe to session-team auto-linking
    const unsubLink = getApi().teams.onSessionLinked((data: { sessionId: string; teamName: string | null }) => {
      useSessionStore.getState().updateSessionInStore(data.sessionId, { team_name: data.teamName })
      // Auto-expand the session in the sidebar when a team is linked
      if (data.teamName) {
        const { expandedSessions } = useUIStore.getState()
        if (!expandedSessions.has(data.sessionId)) {
          const next = new Set(expandedSessions)
          next.add(data.sessionId)
          useUIStore.setState({ expandedSessions: next })
        }
      }
    })

    // Include the exit code, recovery state and new run identity in Workspace.
    const unsubPopout = getApi().popout.onSessionUpdated((sessionId, status, pid, session) => {
      if (session) useSessionStore.getState().updateSessionInStore(sessionId, session)
      else if (status === 'idle' || status === 'active') {
        // Standalone agents can also own temporary, in-memory terminals.
        useSessionStore.getState().updateSessionInStore(sessionId, { status, pid })
        useAgentStore.getState().updateAgentInStore(sessionId, { status, pid })
      }
    })

    // Listen for auto-restarted agents — update store so TerminalView re-attaches
    const unsubAgentRestarted = getApi().terminal.onAgentRestarted((sessionId: string, status: string, pid: number | null) => {
      if (!getFeatures().standaloneAgents) return
      useAgentStore.getState().updateAgentInStore(sessionId, { status: status as any, pid })
    })

    // Listen for completed agent runs — show toast with findings
    const unsubAgentRunComplete = getApi().terminal.onAgentRunComplete((agentId: string, agentName: string, preview: string, level: string) => {
      if (!getFeatures().standaloneAgents) return
      if (level === 'error') {
        useToastStore.getState().addToast(`${agentName}: ${preview}`, 'error')
      }
    })

    // Track which sessions are popped out to separate windows
    const unsubPopoutOpened = getApi().popout.onOpened((sessionId: string) => {
      useUIStore.getState().addPoppedOut(sessionId)
    })
    const unsubPopoutClosed = getApi().popout.onClosed((sessionId: string) => {
      useUIStore.getState().removePoppedOut(sessionId)
    })

    // Listen for failed resume attempts (e.g. "No conversation found to continue")
    const unsubResumeFailed = getApi().terminal.onResumeFailed(({ sessionId, reason }) => {
      // Update store so UI reflects idle state immediately
      const session = useSessionStore.getState().sessions.find((s) => s.id === sessionId)
      if (session) {
        useSessionStore.getState().updateSessionInStore(sessionId, { status: 'idle', pid: null })
        useToastStore.getState().addToast(`Resume failed for "${session.name}": ${reason}. Use "New Session" to start fresh.`, 'error')
      } else {
        useAgentStore.getState().updateAgentInStore(sessionId, { status: 'idle', pid: null })
        useToastStore.getState().addToast(`Resume failed: ${reason}. Use "Start New Session" to start fresh.`, 'error')
      }
    })

    // Idle detection for auto-briefing on return
    let lastActivity = Date.now()
    let wasIdle = false
    const activityHandler = () => { lastActivity = Date.now(); wasIdle = false }
    window.addEventListener('mousemove', activityHandler, { passive: true })
    window.addEventListener('keydown', activityHandler, { passive: true })

    const loadBriefingConfig = async () => {
      const [autoIdle, idleMinutesStr, provider] = await Promise.all([
        getApi().settings.get('briefingAutoIdle'),
        getApi().settings.get('briefingIdleMinutes'),
        getApi().settings.get('briefingProvider')
      ])

      briefingConfigRef.current = {
        autoIdle: autoIdle === 'true',
        idleMinutes: parseInt(idleMinutesStr || '15') || 15,
        provider: provider || 'anthropic'
      }
    }

    void loadBriefingConfig()

    const idleCheckInterval = setInterval(async () => {
      const briefingConfig = briefingConfigRef.current
      if (!briefingConfig.autoIdle) return

      const idleThreshold = briefingConfig.idleMinutes * 60 * 1000
      const elapsed = Date.now() - lastActivity

      if (elapsed >= idleThreshold) {
        wasIdle = true
      } else if (wasIdle) {
        // User just came back from idle
        wasIdle = false
        const key = await getApi().settings.get(`apiKey_${briefingConfig.provider}`)
        if (key) setBriefingOpen(true)
      }
    }, 30000) // Check every 30 seconds

    const handleBriefingSettingsUpdated = () => {
      void loadBriefingConfig()
    }
    window.addEventListener('sorcerer:briefing-settings-updated', handleBriefingSettingsUpdated)

    // Briefing keyboard shortcut: Ctrl+Shift+B
    const briefingKeyHandler = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'B') {
        e.preventDefault()
        setBriefingOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', briefingKeyHandler)

    // Notepad keyboard shortcut: Ctrl+Shift+O
    const notepadKeyHandler = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || useUIStore.getState().activeDialog || useUIStore.getState().contextMenu || document.querySelector('[role="dialog"][aria-modal="true"]')) return
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'o') {
        const rightPanel = useRightPanelStore.getState()
        if (!rightPanel.notepadEnabled) return
        e.preventDefault()
        rightPanel.openTool('notepad')
      }
    }
    window.addEventListener('keydown', notepadKeyHandler)

    // Auto-open briefing on startup if enabled
    getApi().settings.get('briefingAutoStartup').then((v: string | undefined) => {
      if (v === 'true') {
        // Check that an API key is configured before auto-opening
        getApi().settings.get('briefingProvider').then((provider: string | undefined) => {
          const providerId = provider || 'anthropic'
          getApi().settings.get(`apiKey_${providerId}`).then((key: string | undefined) => {
            if (key) setBriefingOpen(true)
          })
        })
      }
    })

    let remotePollingEnabled = false

    // Poll for remote control viewers (which sessions have WS subscribers)
    const pollRemote = async () => {
      if (!remotePollingEnabled || document.hidden) return
      try {
        const ids = await getApi().remote.remoteSessionIds()
        useUIStore.getState().setRemoteSessionIds(ids)
      } catch { /* remote server may not be running */ }
    }

    const updateRemotePollingState = async () => {
      const enabled = await getApi().settings.get('remoteEnabled')
      remotePollingEnabled = enabled === 'true'
      if (!remotePollingEnabled) {
        useUIStore.getState().setRemoteSessionIds([])
        return
      }
      await pollRemote()
    }

    void updateRemotePollingState()
    const remoteInterval = setInterval(() => {
      void pollRemote()
    }, 5000)
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void updateRemotePollingState()
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)

    return () => {
      unsub()
      unsubLink()
      unsubPopout()
      unsubPopoutOpened()
      unsubPopoutClosed()
      unsubResumeFailed()
      unsubAgentRestarted()
      unsubAgentRunComplete()
      window.removeEventListener('keydown', briefingKeyHandler)
      window.removeEventListener('keydown', notepadKeyHandler)
      window.removeEventListener('mousemove', activityHandler)
      window.removeEventListener('keydown', activityHandler)
      window.removeEventListener('sorcerer:briefing-settings-updated', handleBriefingSettingsUpdated)
      clearInterval(idleCheckInterval)
      clearInterval(remoteInterval)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [])

  return (
    <div
      className={dimSidebars ? 'app-shell app-shell--spotlight-sidebars' : 'app-shell'}
      style={{ '--spotlight-blur': `${clampSpotlightBlur(spotlightBlur)}px` } as CSSProperties}
    >
      <Sidebar />
      {workspace.status === 'ready' ? <MainContent /> : workspace.status === 'failed' ? (
        <main className="main-content">
          <div className="terminal-placeholder" role="status">
            Could not load your workspace.
            <button className="terminal-restart-btn" onClick={workspace.retry}>Retry</button>
          </div>
        </main>
      ) : (
        <main className="main-content">
          <div className="launch-screen" role="status" aria-live="polite">
            {emptyAnimation === 'particles' ? (
              <>
                <ParticleCanvas />
                <div className="empty-mark" aria-hidden="true" />
              </>
            ) : emptyAnimation === 'ascii' ? (
              <AsciiBolt className="ascii-bolt--launch" />
            ) : (
              <div className="empty-mark" aria-hidden="true" />
            )}
            <div className="launch-screen-status">Restoring workspace…</div>
          </div>
        </main>
      )}
      <RightCompanionPanel />
      <ContextMenu />
      <ToastContainer />
      {activeDialog === 'new-session' && <NewSessionDialog />}
      <AddProjectDialog />
      <ImportSessionsDialog />
      <DeleteDialog />
      <LandDialog />
      <ArchiveDialog />
      <SettingsDialog />
      {getFeatures().standaloneAgents && activeDialog === 'add-agent' && <AddAgentDialog />}
      {getFeatures().standaloneAgents && <DeleteAgentDialog />}
      <QuickNotesOverlay />
      {getFeatures().standaloneAgents && activeDialog === 'edit-agent-mission' && <EditMissionDialog />}
      <MoveToGroupDialog />
      <ExternalLinkDialog />
      <BriefingPanel open={briefingOpen} onClose={closeBriefing} />
    </div>
  )
}
