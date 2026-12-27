import { createContext, useCallback, useContext, useEffect, useMemo, useState, type DragEventHandler } from 'react'
import { SplitContainer } from './SplitContainer'
import { getApi } from '../api/client'
import { WorkspaceButton, WorkspaceOverview } from './WorkspaceOverview'
import { useRecordVisit } from '../stores/useSessionHistory'
import { Updates } from './Updates'
import { useSessionStore } from '../stores/useSessionStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useAgentStore } from '../stores/useAgentStore'
import { useUIStore, findLeaf, findLeafBySession } from '../stores/useUIStore'
import { OrphanWorkspaceBanner } from './OrphanWorkspaceBanner'
import { GitBranchIcon, TerminalIcon, BotIcon, NotesIcon, SplitHorizontalIcon, SplitVerticalIcon, ExpandHorizontalIcon, ExpandVerticalIcon, BalanceLayoutIcon, MaximizeIcon, MinimizeIcon, EyeIcon, EyeOffIcon } from './icons'
import { canExpandPanel } from '../utils/expandPanelLayout'
import { getAvailableDropZones, type PanelDropZone } from '../utils/splitLayout'
import { PANEL_DRAG_MIME, computePanelDropZone, getPanelDropZoneLabel } from '../utils/panelDragDrop'
import { TerminalView } from './TerminalView'
import { QuickNotesPanel, parseQuickNotesPanelId } from './QuickNotesPanel'
import { useQuickNotesStore } from '../stores/useQuickNotesStore'
import { useToastStore } from '../stores/useToastStore'
import { MissionPanel } from './MissionPanel'
import { ParticleCanvas } from './ParticleCanvas'
import { AsciiBolt, EmptyWindow } from './EmptyWindow'
import { useAnimationSettings } from '../hooks/useAnimationSettings'
import { PanelActionsMenu, type PanelActionMenuItem } from './PanelActionsMenu'
import type { Session, Agent, SessionResumeHealth, SessionDiagnostics, SplitNode } from '../types'
import { sameLocalPath } from '../../../shared/worktree-branch'

function IdleSessionPanel({ session }: { session: Session }) {
  const resumeSession = useSessionStore((s) => s.resumeSession)
  const restartSession = useSessionStore((s) => s.restartSession)
  const pendingAction = useSessionStore((s) => s.pendingActions[session.id] || null)
  const [resumeHealth, setResumeHealth] = useState<SessionResumeHealth | null>(null)
  const [diagnostics, setDiagnostics] = useState<SessionDiagnostics | null>(null)
  const [showDiagnostics, setShowDiagnostics] = useState(false)

  useEffect(() => {
    let current = true
    setResumeHealth(null)
    getApi().session.resumeHealth(session.id).then(health => {
      if (current) setResumeHealth(health)
    }).catch(() => { /* The main process revalidates before resuming. */ })
    return () => { current = false }
  }, [
    session.id,
    session.worktree_path,
    session.provider,
    session.status,
    session.provider_session_id,
    session.provider_session_source,
    session.resume_status,
    session.resume_reason
  ])

  useEffect(() => {
    if (!showDiagnostics) return
    let current = true
    setDiagnostics(null)
    getApi().session.diagnostics(session.id).then(result => {
      if (current) setDiagnostics(result)
    }).catch(() => { /* Diagnostics are optional. */ })
    return () => { current = false }
  }, [session.id, showDiagnostics])

  const isDeprecated = Boolean(resumeHealth?.deprecated) || session.provider === 'gemini'
  const canResume = !isDeprecated && (resumeHealth?.canResume ?? true)
  const resumeHint = resumeHealth?.reason || (isDeprecated ? 'Gemini CLI has been deprecated in Sorcerer. Create a new session with Antigravity CLI instead.' : null)
  const restartLabel = session.provider === 'opencode' ? 'Start New Session' : 'New Session'
  const isResuming = pendingAction === 'resume'
  const isRestarting = pendingAction === 'restart'

  const copyValue = (value: string | null | undefined) => {
    if (!value) return
    void navigator.clipboard.writeText(value)
  }

  return (
    <div className="terminal-placeholder">
      <TerminalIcon className="terminal-placeholder-icon" />
      <div className="terminal-placeholder-text">
        Session <strong>{session.name}</strong> has ended{session.last_exit_code != null && session.last_exit_code !== 0 ? ' with exit code ' + session.last_exit_code : ''}.
      </div>
      {resumeHint && (
        <div className="terminal-placeholder-hint">
          {resumeHint}
        </div>
      )}
      <button
        className="terminal-info-btn"
        aria-expanded={showDiagnostics}
        onClick={() => setShowDiagnostics((current) => !current)}
      >
        {showDiagnostics ? 'Hide session info' : 'Session info'}
      </button>
      {showDiagnostics && diagnostics && (
        <div className="terminal-diagnostics">
          <div className="terminal-diagnostics-row">
            <span className="terminal-diagnostics-label">Sorcerer Session</span>
            <button className="terminal-diagnostics-value" onClick={() => copyValue(diagnostics.sessionId)}>
              {diagnostics.sessionId}
            </button>
          </div>
          <div className="terminal-diagnostics-row">
            <span className="terminal-diagnostics-label">{diagnostics.providerThreadLabel}</span>
            <button className="terminal-diagnostics-value" onClick={() => copyValue(diagnostics.providerThreadId)}>
              {diagnostics.providerThreadId || 'Unavailable'}
            </button>
          </div>
          <div className="terminal-diagnostics-row">
            <span className="terminal-diagnostics-label">Resume Source</span>
            <span className="terminal-diagnostics-text">{diagnostics.providerThreadSource || 'Unknown'}</span>
          </div>
        </div>
      )}
      {!isDeprecated && (
        <div className="terminal-action-row">
          {canResume && (
            <button className="terminal-restart-btn terminal-restart-btn--primary" disabled={!!pendingAction} onClick={() => resumeSession(session.id)}>
              {isResuming ? <span className="btn-spinner btn-spinner--sm" /> : (
                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M6 3.5a.5.5 0 0 1 .795-.404l6 4.5a.5.5 0 0 1 0 .808l-6 4.5A.5.5 0 0 1 6 12.5v-9z" />
                </svg>
              )}
              {isResuming ? 'Resuming…' : 'Resume'}
            </button>
          )}
          <button className={`terminal-restart-btn${!canResume ? ' terminal-restart-btn--primary' : ''}`} disabled={!!pendingAction} onClick={() => restartSession(session.id)}>
            {isRestarting ? <span className="btn-spinner btn-spinner--sm" /> : (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z" />
                <path fillRule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z" />
              </svg>
            )}
            {isRestarting ? 'Starting…' : restartLabel}
          </button>
        </div>
      )}
    </div>
  )
}

function IdleQuickTerminalPanel({ session }: { session: Session }) {
  const restartSession = useSessionStore((s) => s.restartSession)
  return (
    <div className="terminal-placeholder">
      <TerminalIcon className="terminal-placeholder-icon" />
      <div className="terminal-placeholder-text">
        Terminal has ended.
      </div>
      <div className="terminal-action-row">
        <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={() => restartSession(session.id)}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
            <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z" />
            <path fillRule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z" />
          </svg>
          Restart
        </button>
      </div>
    </div>
  )
}

function IdleAgentPanel({ agent }: { agent: Agent }) {
  const resumeAgent = useAgentStore((s) => s.resumeAgent)
  const restartAgent = useAgentStore((s) => s.restartAgent)
  const startAgent = useAgentStore((s) => s.startAgent)
  const [hasConversation, setHasConversation] = useState<boolean | null>(null)
  const isAutonomous = !!agent.mission
  const isDeprecated = agent.provider === 'gemini'

  useEffect(() => {
    if (!isAutonomous && !isDeprecated) {
      getApi().agent.hasConversation(agent.id).then(setHasConversation)
    }
  }, [agent.id, isAutonomous, isDeprecated])

  return (
    <div className="terminal-placeholder">
      <BotIcon className="terminal-placeholder-icon" />
      <div className="terminal-placeholder-text">
        Agent <strong>{agent.name}</strong> has {isAutonomous ? 'stopped' : 'ended'}.
      </div>
      {isDeprecated ? (
        <div className="terminal-placeholder-hint">
          Gemini CLI has been deprecated in Sorcerer. Create a new agent with Antigravity CLI instead.
        </div>
      ) : isAutonomous && agent.auto_restart ? (
        <div className="terminal-placeholder-hint">
          Auto-restart is enabled — agent will restart in {agent.restart_delay}s.
        </div>
      ) : isAutonomous ? (
        <div className="terminal-placeholder-hint">
          Mission completed. Restart to run again.
        </div>
      ) : hasConversation === false ? (
        <div className="terminal-placeholder-hint">
          No conversation history found — conversation data may have expired.
        </div>
      ) : null}
      {!isDeprecated && (
        <div className="terminal-action-row">
          {isAutonomous ? (
            <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={() => {
              void startAgent(agent.id).catch((error) => {
                useToastStore.getState().addToast(error instanceof Error ? error.message : 'Could not start agent. Please try again.', 'error')
              })
            }}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z" />
                <path fillRule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z" />
              </svg>
              Restart Mission
            </button>
          ) : (
            <>
              {hasConversation !== false && (
                <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={() => resumeAgent(agent.id)}>
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M6 3.5a.5.5 0 0 1 .795-.404l6 4.5a.5.5 0 0 1 0 .808l-6 4.5A.5.5 0 0 1 6 12.5v-9z" />
                  </svg>
                  Resume
                </button>
              )}
              <button className={`terminal-restart-btn${hasConversation === false ? ' terminal-restart-btn--primary' : ''}`} onClick={() => restartAgent(agent.id)}>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                  <path d="M11.534 7h3.932a.25.25 0 0 1 .192.41l-1.966 2.36a.25.25 0 0 1-.384 0l-1.966-2.36a.25.25 0 0 1 .192-.41zm-11 2h3.932a.25.25 0 0 0 .192-.41L2.692 6.23a.25.25 0 0 0-.384 0L.342 8.59A.25.25 0 0 0 .534 9z" />
                  <path fillRule="evenodd" d="M8 3c-1.552 0-2.94.707-3.857 1.818a.5.5 0 1 1-.771-.636A6.002 6.002 0 0 1 13.917 7H12.9A5.002 5.002 0 0 0 8 3zM3.1 9a5.002 5.002 0 0 0 8.757 2.182.5.5 0 1 1 .771.636A6.002 6.002 0 0 1 2.083 9H3.1z" />
                </svg>
                New Session
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function TerminalPanel({ session, agent, isFocused = true, isFocusOverlay }: {
  session: Session | undefined
  agent: Agent | undefined
  isFocused?: boolean
  isFocusOverlay?: boolean
}) {
  const activeItem = session || agent

  if (!activeItem) {
    return (
      <div className="terminal-placeholder">
        <TerminalIcon className="terminal-placeholder-icon" />
        <div className="terminal-placeholder-text">
          Select a session to connect to its terminal<br />
          or press <kbd>Ctrl</kbd> + <kbd>N</kbd> to start a new one
        </div>
      </div>
    )
  }

  if (session?.status === 'archived') {
    return (
      <div className="terminal-placeholder">
        <TerminalIcon className="terminal-placeholder-icon" />
        <div className="terminal-placeholder-text">
          Session <strong>{session.name}</strong> is archived.<br />
          Right-click to restore or delete it.
        </div>
      </div>
    )
  }

  // Scheduled mission agents get a run history panel, not a terminal
  if (agent?.mission && agent?.schedule_minutes > 0) {
    return <MissionPanel agent={agent} />
  }

  if (activeItem.status === 'idle') {
    if (session?.type === 'quick-terminal') return <IdleQuickTerminalPanel session={session} />
    if (agent) return <IdleAgentPanel agent={agent} />
    return <IdleSessionPanel key={session!.id} session={session!} />
  }

  return <TerminalView sessionId={activeItem.id} pid={activeItem.pid} isFocused={isFocused} isFocusOverlay={isFocusOverlay} />
}

function PanelHeaderInfo({ session, agent }: { session?: Session; agent?: Agent }) {
  const { projects } = useProjectStore()
  if (agent) {
    return (
      <span className="split-panel-name">
        <BotIcon style={{ width: 12, height: 12, opacity: 0.5, flexShrink: 0 }} />
        {agent.name}
      </span>
    )
  }
  if (!session) return <span className="split-panel-name">Empty</span>

  const project = projects.find((p) => p.id === session.project_id)
  const isMainRepo = sameLocalPath(session.worktree_path, project?.path)
  const mainRepoTitle = isMainRepo && session.branch
    ? `Main repository checkout on ${session.branch} — not a separate worktree`
    : undefined

  return (
    <span className="split-panel-name">
      {project && (
        <>
          <span className="split-panel-project">{project.name}</span>
          <span className="split-panel-sep">/</span>
        </>
      )}
      {session.name}
      {session.branch && session.type !== 'quick-terminal' && (
        <>
          {isMainRepo && (
            <span className="tree-meta-badge split-panel-direct-badge" title={mainRepoTitle}>
              direct
            </span>
          )}
          <span className="split-panel-branch" title={mainRepoTitle}>
            <GitBranchIcon />
            {session.branch}
          </span>
        </>
      )}
    </span>
  )
}

function FocusModeOverlay({
  sessionId,
  onClose,
}: {
  sessionId: string
  onClose: () => void
}) {
  const sessions = useSessionStore((s) => s.sessions)
  const agents = useAgentStore((s) => s.agents)
  const quickNotes = sessionId.startsWith('quicknotes:') ? parseQuickNotesPanelId(sessionId) : null
  const session = !quickNotes ? sessions.find((s) => s.id === sessionId) : undefined
  const agent = !quickNotes && !session ? agents.find((a) => a.id === sessionId) : undefined
  const isWide = !quickNotes

  let quickNotesName = 'Notes'
  if (quickNotes) {
    if (quickNotes.parentType === 'session') {
      const parentSession = sessions.find((x) => x.id === quickNotes.parentId)
      quickNotesName = `Notes: ${parentSession?.name ?? 'Session'}`
    } else {
      const parentAgent = agents.find((x) => x.id === quickNotes.parentId)
      quickNotesName = `Notes: ${parentAgent?.name ?? 'Agent'}`
    }
  }

  return (
    <div className="focus-mode-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`focus-mode-shell${isWide ? ' focus-mode-shell--wide' : ''}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="split-panel-titlebar focus-mode-shell__titlebar">
          {quickNotes ? (
            <span className="split-panel-name">{quickNotesName}</span>
          ) : (
            <PanelHeaderInfo session={session} agent={agent} />
          )}
          <div className="split-panel-actions focus-mode-shell__actions">
            <button className="split-panel-action split-panel-action--text focus-mode-shell__close" onClick={onClose}>Exit</button>
          </div>
        </div>
        <div className="focus-mode-shell__content">
          {quickNotes ? (
            <QuickNotesPanel panelSessionId={sessionId} />
          ) : (
            <TerminalPanel session={session} agent={agent} isFocused isFocusOverlay />
          )}
        </div>
      </div>
    </div>
  )
}

export function EmptyPanelPlaceholder({
  onDragOver,
  onDrop
}: {
  onDragOver?: DragEventHandler<HTMLDivElement>
  onDrop?: DragEventHandler<HTMLDivElement>
}) {
  const { emptyAnimation } = useAnimationSettings()
  return (
    <div
      className="terminal-placeholder terminal-placeholder--empty"
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      {emptyAnimation === 'particles' ? (
        <>
          <ParticleCanvas />
          <div className="empty-mark empty-mark--panel" aria-hidden="true" />
        </>
      ) : emptyAnimation === 'ascii' ? (
        <AsciiBolt className="ascii-bolt--panel" />
      ) : (
        <div className="empty-mark empty-mark--panel" aria-hidden="true" />
      )}
      <div className="terminal-placeholder-text">
        Click or drag a session from the sidebar to open it here
      </div>
    </div>
  )
}

interface PanelDropTarget {
  panelId: string
  zone: PanelDropZone
}

interface PanelDragContextValue {
  draggingPanelId: string | null
  dropTarget: PanelDropTarget | null
  startDrag: (panelId: string) => void
  updateDropTarget: (panelId: string, zone: PanelDropZone | null) => void
  clearDropTarget: (panelId: string) => void
  endDrag: () => void
}

const PanelDragContext = createContext<PanelDragContextValue | null>(null)

function SplitNodeView({ node }: { node: SplitNode }) {
  const { splitRoot, focusedPanelId, setFocusedPanel, closePanel, setSplitRatio, setPanelSession, splitRight, splitDown, expandPanel, movePanel, balanceLayout, maximizedPanelId, toggleMaximizePanel, spotlightMode, spotlightIncludeSidebars, toggleSpotlightMode } = useUIStore()
  const { sessions, setActiveSession, deleteSession, createQuickTerminal, addLocalSession } = useSessionStore()
  const { agents: agentsList } = useAgentStore()
  const panelDrag = useContext(PanelDragContext)

  if (node.type === 'leaf') {
    const isQuickNotes = node.sessionId?.startsWith('quicknotes:') ?? false
    const parsedNotes = isQuickNotes && node.sessionId ? parseQuickNotesPanelId(node.sessionId) : null
    const session = node.sessionId && !isQuickNotes ? sessions.find((s) => s.id === node.sessionId) : undefined
    const agent = node.sessionId && !session && !isQuickNotes ? agentsList.find((a) => a.id === node.sessionId) : undefined
    const activeItem = session || agent
    const isFocused = focusedPanelId === node.id
    const isMaximized = maximizedPanelId === node.id
    const draggingPanelId = panelDrag?.draggingPanelId ?? null
    const dropTarget = panelDrag?.dropTarget ?? null
    const canDragPanel = splitRoot?.type === 'split' && !maximizedPanelId
    const isDragSource = draggingPanelId === node.id
    const showDropShield = draggingPanelId !== null && draggingPanelId !== node.id
    const activeDropZone = dropTarget?.panelId === node.id ? dropTarget.zone : null
    const isDimmedBySpotlight = spotlightMode && !!focusedPanelId && !isFocused && !draggingPanelId
    const showTurnOffSpotlight = spotlightMode && isFocused && ((!isMaximized && splitRoot?.type === 'split') || spotlightIncludeSidebars)
    const isEmpty = node.sessionId === null

    // Resolve quicknotes panel name
    let quickNotesName = 'Notes'
    if (parsedNotes) {
      if (parsedNotes.parentType === 'session') {
        const s = sessions.find((x) => x.id === parsedNotes.parentId)
        quickNotesName = `Notes: ${s?.name ?? 'Session'}`
      } else {
        const a = agentsList.find((x) => x.id === parsedNotes.parentId)
        quickNotesName = `Notes: ${a?.name ?? 'Agent'}`
      }
    }

    const handleClick = () => {
      setFocusedPanel(node.id)
      if (node.sessionId && !isQuickNotes) setActiveSession(node.sessionId)
    }

    const handleDragOver = (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
    }

    const handleDrop = (e: React.DragEvent) => {
      e.preventDefault()
      try {
        const data = JSON.parse(e.dataTransfer.getData('application/json'))
        if (data.type === 'session' && data.id) {
          setPanelSession(node.id, data.id)
          setFocusedPanel(node.id)
          setActiveSession(data.id)
        }
      } catch { /* ignore bad data */ }
    }

    const handlePanelDragStart: DragEventHandler<HTMLDivElement> = (e) => {
      if (!canDragPanel) {
        e.preventDefault()
        return
      }
      const target = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement
      if (target?.closest('.split-panel-actions, button')) {
        e.preventDefault()
        return
      }
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData(PANEL_DRAG_MIME, node.id)
      panelDrag?.startDrag(node.id)
    }

    const handlePanelDragEnd: DragEventHandler<HTMLDivElement> = () => {
      panelDrag?.endDrag()
    }

    const handleShieldDragOver: DragEventHandler<HTMLDivElement> = (e) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const sourceId = draggingPanelId || e.dataTransfer.getData(PANEL_DRAG_MIME)
      const allowedZones = splitRoot && sourceId
        ? getAvailableDropZones(splitRoot, sourceId, node.id)
        : undefined
      const zone = computePanelDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY, allowedZones)
      panelDrag?.updateDropTarget(node.id, zone)
    }

    const handleShieldDragLeave: DragEventHandler<HTMLDivElement> = (e) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        panelDrag?.clearDropTarget(node.id)
      }
    }

    const handleShieldDrop: DragEventHandler<HTMLDivElement> = (e) => {
      e.preventDefault()
      e.stopPropagation()
      const sourceId = draggingPanelId || e.dataTransfer.getData(PANEL_DRAG_MIME)
      const allowedZones = splitRoot && sourceId
        ? getAvailableDropZones(splitRoot, sourceId, node.id)
        : undefined
      const zone = computePanelDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY, allowedZones)
        ?? (dropTarget?.panelId === node.id ? dropTarget.zone : null)
      if (sourceId && zone && sourceId !== node.id) {
        movePanel(sourceId, node.id, zone)
      }
      panelDrag?.endDrag()
    }

    // Helper to open quick notes split panel
    const ensureExpanded = (id: string) => {
      if (!useUIStore.getState().expandedSessions.has(id)) {
        useUIStore.getState().toggleSession(id)
      }
    }

    // If the focused panel is empty, fill it instead of creating a new split.
    // When no empty panel is available, split from this panel (node.id), not from
    // whatever panel happens to be focused.
    const fillEmptyOrSplit = (sessionId: string) => {
      const { splitRoot: root, focusedPanelId: fpId } = useUIStore.getState()
      if (root && fpId) {
        const focused = findLeaf(root, fpId)
        if (focused && focused.sessionId === null) {
          setPanelSession(fpId, sessionId)
          setActiveSession(sessionId)
          return
        }
      }
      setFocusedPanel(node.id)
      splitRight(sessionId)
    }

    // Same as fillEmptyOrSplit but for non-session panel content (e.g. Quick Notes)
    // that shouldn't touch activeSessionId.
    const fillEmptyOrSplitPanel = (panelSessionId: string) => {
      const { splitRoot: root, focusedPanelId: fpId } = useUIStore.getState()
      if (root && fpId) {
        const focused = findLeaf(root, fpId)
        if (focused && focused.sessionId === null) {
          setPanelSession(fpId, panelSessionId)
          return
        }
      }
      setFocusedPanel(node.id)
      splitRight(panelSessionId)
    }

    const openQuickNotesSplit = (parentId: string, parentType: 'session' | 'agent') => {
      const notePanelId = `quicknotes:${parentType}:${parentId}`
      useQuickNotesStore.getState().addNotePanel(parentId)
      ensureExpanded(parentId)
      fillEmptyOrSplitPanel(notePanelId)
      const { splitRoot: root } = useUIStore.getState()
      if (root) {
        const leaf = findLeafBySession(root, notePanelId)
        if (leaf) setFocusedPanel(leaf.id)
      }
    }

    const panelMenuItems: PanelActionMenuItem[] = []
    if (session && session.type !== 'quick-terminal') {
      panelMenuItems.push(
        {
          label: 'Open Quick Notes',
          icon: <NotesIcon />,
          action: () => openQuickNotesSplit(session.id, 'session')
        },
        {
          label: 'Open Quick Terminal',
          icon: <TerminalIcon />,
          action: async () => {
            const newSession = await createQuickTerminal(session.id)
            if (!newSession) return
            ensureExpanded(session.id)
            fillEmptyOrSplit(newSession.id)
            const { splitRoot: root } = useUIStore.getState()
            if (root) {
              const leaf = findLeafBySession(root, newSession.id)
              if (leaf) setFocusedPanel(leaf.id)
            }
            setActiveSession(newSession.id)
          }
        }
      )
    }
    if (agent) {
      panelMenuItems.push(
        {
          label: 'Open Quick Notes',
          icon: <NotesIcon />,
          action: () => openQuickNotesSplit(agent.id, 'agent')
        },
        {
          label: 'Open Quick Terminal',
          icon: <TerminalIcon />,
          action: async () => {
            const qt = await getApi().agent.createQuickTerminal(agent.id)
            if (!qt) return
            addLocalSession(qt as any)
            ensureExpanded(agent.id)
            fillEmptyOrSplit(qt.id)
            const { splitRoot: root } = useUIStore.getState()
            if (root) {
              const leaf = findLeafBySession(root, qt.id)
              if (leaf) setFocusedPanel(leaf.id)
            }
            setActiveSession(qt.id)
          }
        }
      )
    }
    if (panelMenuItems.length > 0 && node.sessionId) {
      panelMenuItems.push({ type: 'separator' })
    }
    if (node.sessionId) {
      panelMenuItems.push(
        {
          label: 'Split Right',
          icon: <SplitHorizontalIcon />,
          action: () => {
            setFocusedPanel(node.id)
            splitRight(node.sessionId!)
          }
        },
        {
          label: 'Split Down',
          icon: <SplitVerticalIcon />,
          action: () => {
            setFocusedPanel(node.id)
            splitDown(node.sessionId!)
          }
        }
      )
    }
    if (panelMenuItems.length > 0) {
      panelMenuItems.push({ type: 'separator' })
    }
    if (splitRoot?.type === 'split') {
      panelMenuItems.push(
        {
          label: 'Expand horizontally',
          icon: <ExpandHorizontalIcon />,
          disabled: !canExpandPanel(splitRoot, node.id, 'horizontal'),
          action: () => expandPanel(node.id, 'horizontal')
        },
        {
          label: 'Expand vertically',
          icon: <ExpandVerticalIcon />,
          disabled: !canExpandPanel(splitRoot, node.id, 'vertical'),
          action: () => expandPanel(node.id, 'vertical')
        },
        { label: 'Balance Layout', icon: <BalanceLayoutIcon />, action: balanceLayout },
        { type: 'separator' }
      )
    }
    panelMenuItems.push(
      {
        label: spotlightMode ? 'Turn off Spotlight' : 'Spotlight',
        icon: <EyeIcon />,
        active: spotlightMode,
        action: () => {
          setFocusedPanel(node.id)
          toggleSpotlightMode()
        }
      },
      {
        label: maximizedPanelId === node.id ? 'Restore' : 'Maximize',
        icon: maximizedPanelId === node.id ? <MinimizeIcon /> : <MaximizeIcon />,
        active: maximizedPanelId === node.id,
        action: () => toggleMaximizePanel(node.id)
      }
    )

    return (
      <div
        className={`split-panel ${isFocused ? 'split-panel--focused' : ''} ${isDimmedBySpotlight ? 'split-panel--spotlight-dimmed' : ''} ${isDragSource ? 'split-panel--drag-source' : ''}`}
        onClick={handleClick}
      >
        <div
          className={`split-panel-titlebar${canDragPanel ? ' split-panel-titlebar--draggable' : ''}`}
          draggable={canDragPanel}
          title={canDragPanel ? 'Drag to swap or dock panel' : undefined}
          onDragStart={handlePanelDragStart}
          onDragEnd={handlePanelDragEnd}
        >
          {isQuickNotes ? (
            <span className="split-panel-name">{quickNotesName}</span>
          ) : (
            <PanelHeaderInfo session={session} agent={agent} />
          )}
          <div className="split-panel-actions">
            {showTurnOffSpotlight && (
              <button
                type="button"
                className="split-panel-action split-panel-action--mode"
                title="Turn off Spotlight"
                aria-label="Turn off Spotlight"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleSpotlightMode()
                }}
              >
                <EyeOffIcon />
              </button>
            )}
            {isMaximized && (
              <button
                type="button"
                className="split-panel-action split-panel-action--mode"
                title="Restore"
                aria-label="Restore"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleMaximizePanel(node.id)
                }}
              >
                <MinimizeIcon />
              </button>
            )}
            <PanelActionsMenu items={panelMenuItems} />
            <button
              type="button"
              className="split-panel-close"
              aria-label="Close panel"
              title="Close panel (Ctrl+W)"
              onClick={(e) => {
              e.stopPropagation()
              // Quick notes: remove from openNotePanels
              if (isQuickNotes && parsedNotes) {
                useQuickNotesStore.getState().removeNotePanel(parsedNotes.parentId)
              }
              // Quick terminals: auto-delete on panel close
              if (session?.type === 'quick-terminal') {
                void deleteSession(session.id).then(() => closePanel(node.id)).catch(() => {
                  useToastStore.getState().addToast('Could not close the terminal. Please try again.', 'error')
                })
                return
              }
              closePanel(node.id)
            }}>&times;</button>
          </div>
        </div>
        <div className="split-panel-body">
          {isQuickNotes && node.sessionId ? (
            <QuickNotesPanel panelSessionId={node.sessionId} />
          ) : isEmpty ? (
            <EmptyPanelPlaceholder onDragOver={handleDragOver} onDrop={handleDrop} />
          ) : session?.status === 'archived' ? (
            <div className="terminal-placeholder">
              <TerminalIcon className="terminal-placeholder-icon" />
              <div className="terminal-placeholder-text">
                Session <strong>{session.name}</strong> is archived.
              </div>
            </div>
          ) : activeItem?.status === 'idle' ? (
            session?.type === 'quick-terminal' ? <IdleQuickTerminalPanel session={session} />
            : agent ? <IdleAgentPanel agent={agent} /> : <IdleSessionPanel session={session!} />
          ) : activeItem ? (
            <TerminalView sessionId={activeItem.id} pid={agent?.mission && agent.schedule_minutes > 0 ? null : activeItem.pid} isFocused={isFocused} />
          ) : (
            <div className="terminal-placeholder">
              <TerminalIcon className="terminal-placeholder-icon" />
              <div className="terminal-placeholder-text">Session not found</div>
            </div>
          )}
        </div>
        {showDropShield && (
          <div
            className="split-panel-drop-shield"
            data-drop-panel={node.id}
            onDragOver={handleShieldDragOver}
            onDragLeave={handleShieldDragLeave}
            onDrop={handleShieldDrop}
          />
        )}
        {activeDropZone && (
          <div
            className={`split-panel-drop-preview split-panel-drop-preview--${activeDropZone}`}
            aria-hidden="true"
          >
            <span className="split-panel-drop-preview-label">
              {getPanelDropZoneLabel(activeDropZone)}
            </span>
          </div>
        )}
      </div>
    )
  }

  return (
    <SplitContainer node={node} onResize={setSplitRatio}>
      <SplitNodeView node={node.children[0]} />
      <SplitNodeView node={node.children[1]} />
    </SplitContainer>
  )
}

export function MainContent() {
  const { sessions, activeSessionId, setActiveSession, deleteSession, createQuickTerminal, addLocalSession } = useSessionStore()
  const { projects } = useProjectStore()
  const { agents: agentsList } = useAgentStore()
  const { splitRoot, splitRight, splitDown, focusedPanelId, maximizedPanelId, focusModeSessionId, exitFocusMode, spotlightMode, spotlightIncludeSidebars, toggleSpotlightMode } = useUIStore()
  const { particlesEnabled, particleIntensity, emptyAnimation } = useAnimationSettings()
  const [workspaceClosed, setWorkspaceClosed] = useState(false)
  const [draggingPanelId, setDraggingPanelId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<PanelDropTarget | null>(null)

  const startDrag = useCallback((panelId: string) => {
    setDraggingPanelId(panelId)
    setDropTarget(null)
  }, [])

  const updateDropTarget = useCallback((panelId: string, zone: PanelDropZone | null) => {
    setDropTarget((current) => {
      if (!zone) return current?.panelId === panelId ? null : current
      if (current?.panelId === panelId && current.zone === zone) return current
      return { panelId, zone }
    })
  }, [])

  const clearDropTarget = useCallback((panelId: string) => {
    setDropTarget((current) => (current?.panelId === panelId ? null : current))
  }, [])

  const endDrag = useCallback(() => {
    setDraggingPanelId(null)
    setDropTarget(null)
  }, [])

  useEffect(() => {
    if (!draggingPanelId) return
    const handleWindowDragEnd = () => endDrag()
    window.addEventListener('dragend', handleWindowDragEnd)
    window.addEventListener('drop', handleWindowDragEnd)
    return () => {
      window.removeEventListener('dragend', handleWindowDragEnd)
      window.removeEventListener('drop', handleWindowDragEnd)
    }
  }, [draggingPanelId, endDrag])

  const panelDragContextValue = useMemo<PanelDragContextValue>(() => ({
    draggingPanelId,
    dropTarget,
    startDrag,
    updateDropTarget,
    clearDropTarget,
    endDrag
  }), [draggingPanelId, dropTarget, startDrag, updateDropTarget, clearDropTarget, endDrag])

  const activeSession = sessions.find((s) => s.id === activeSessionId)
  const viewedPanel = maximizedPanelId || focusedPanelId
  const viewedId = focusModeSessionId || (splitRoot && viewedPanel ? findLeaf(splitRoot, viewedPanel)?.sessionId : activeSessionId)
  useRecordVisit(viewedId === activeSessionId ? activeSession : sessions.find(s => s.id === viewedId))
  const activeAgent = !activeSession && activeSessionId
    ? agentsList.find((a) => a.id === activeSessionId)
    : undefined
  const activeQuickNotes = activeSessionId?.startsWith('quicknotes:')
    ? parseQuickNotesPanelId(activeSessionId)
    : null

  const hasActiveSessions = sessions.some((s) => s.status === 'active')
  // Empty state = no split layout and no active item selected
  const showingEmptyState = !splitRoot && !activeSession && !activeAgent && !activeQuickNotes
  const showWorkspace = showingEmptyState && !workspaceClosed
  const showSinglePanelSpotlightOff = spotlightMode && spotlightIncludeSidebars
  const activePanelMenuItems: PanelActionMenuItem[] = []

  if (activeQuickNotes && activeSessionId) {
    activePanelMenuItems.push(
      { label: 'Split Right', icon: <SplitHorizontalIcon />, action: () => splitRight(activeSessionId) },
      { label: 'Split Down', icon: <SplitVerticalIcon />, action: () => splitDown(activeSessionId) },
      { type: 'separator' },
      {
        label: spotlightMode ? 'Turn off Spotlight' : 'Spotlight',
        icon: <EyeIcon />,
        active: spotlightMode,
        action: toggleSpotlightMode
      }
    )
  } else if (activeSession) {
    if (activeSession.type !== 'quick-terminal') {
      activePanelMenuItems.push(
        {
          label: 'Open Quick Notes',
          icon: <NotesIcon />,
          action: () => {
            const notePanelId = `quicknotes:session:${activeSession.id}`
            useQuickNotesStore.getState().addNotePanel(activeSession.id)
            if (!useUIStore.getState().expandedSessions.has(activeSession.id)) {
              useUIStore.getState().toggleSession(activeSession.id)
            }
            useSessionStore.setState({ activeSessionId: notePanelId })
          }
        },
        {
          label: 'Open Quick Terminal',
          icon: <TerminalIcon />,
          action: async () => {
            const originalId = activeSession.id
            const newSession = await createQuickTerminal(activeSession.id)
            if (!newSession) return
            if (!useUIStore.getState().expandedSessions.has(activeSession.id)) {
              useUIStore.getState().toggleSession(activeSession.id)
            }
            useSessionStore.setState({ activeSessionId: originalId })
            splitRight(newSession.id)
            const { splitRoot: root, setFocusedPanel } = useUIStore.getState()
            if (root) {
              const leaf = findLeafBySession(root, newSession.id)
              if (leaf) setFocusedPanel(leaf.id)
            }
            setActiveSession(newSession.id)
          }
        }
      )
    }
    if (activePanelMenuItems.length > 0) {
      activePanelMenuItems.push({ type: 'separator' })
    }
    activePanelMenuItems.push(
      { label: 'Split Right', icon: <SplitHorizontalIcon />, action: () => splitRight(activeSession.id) },
      { label: 'Split Down', icon: <SplitVerticalIcon />, action: () => splitDown(activeSession.id) },
      { type: 'separator' },
      {
        label: spotlightMode ? 'Turn off Spotlight' : 'Spotlight',
        icon: <EyeIcon />,
        active: spotlightMode,
        action: toggleSpotlightMode
      }
    )
  } else if (activeAgent) {
    activePanelMenuItems.push(
      {
        label: 'Open Quick Notes',
        icon: <NotesIcon />,
        action: () => {
          const notePanelId = `quicknotes:agent:${activeAgent.id}`
          useQuickNotesStore.getState().addNotePanel(activeAgent.id)
          if (!useUIStore.getState().expandedSessions.has(activeAgent.id)) {
            useUIStore.getState().toggleSession(activeAgent.id)
          }
          useSessionStore.setState({ activeSessionId: notePanelId })
        }
      },
      {
        label: 'Open Quick Terminal',
        icon: <TerminalIcon />,
        action: async () => {
          const originalId = activeAgent.id
          const qt = await getApi().agent.createQuickTerminal(activeAgent.id)
          if (!qt) return
          addLocalSession(qt as any)
          if (!useUIStore.getState().expandedSessions.has(activeAgent.id)) {
            useUIStore.getState().toggleSession(activeAgent.id)
          }
          useSessionStore.setState({ activeSessionId: originalId })
          splitRight(qt.id)
          const { splitRoot: root, setFocusedPanel } = useUIStore.getState()
          if (root) {
            const leaf = findLeafBySession(root, qt.id)
            if (leaf) setFocusedPanel(leaf.id)
          }
          setActiveSession(qt.id)
        }
      },
      { type: 'separator' },
      { label: 'Split Right', icon: <SplitHorizontalIcon />, action: () => splitRight(activeAgent.id) },
      { label: 'Split Down', icon: <SplitVerticalIcon />, action: () => splitDown(activeAgent.id) },
      { type: 'separator' },
      {
        label: spotlightMode ? 'Turn off Spotlight' : 'Spotlight',
        icon: <EyeIcon />,
        active: spotlightMode,
        action: toggleSpotlightMode
      }
    )
  }

  useEffect(() => {
    if (!focusModeSessionId) return
    const focusQuickNotes = focusModeSessionId.startsWith('quicknotes:') ? parseQuickNotesPanelId(focusModeSessionId) : null
    if (focusQuickNotes) {
      const parentExists = focusQuickNotes.parentType === 'session'
        ? sessions.some((s) => s.id === focusQuickNotes.parentId)
        : agentsList.some((a) => a.id === focusQuickNotes.parentId)
      if (!parentExists) exitFocusMode()
      return
    }
    const itemExists = sessions.some((s) => s.id === focusModeSessionId) || agentsList.some((a) => a.id === focusModeSessionId)
    if (!itemExists) exitFocusMode()
  }, [focusModeSessionId, sessions, agentsList, exitFocusMode])

  return (
    <div className="main-content">
      {/* Titlebar — minimal drag region */}
      <div className="main-titlebar">
        {particlesEnabled && hasActiveSessions && !showingEmptyState && (
          <ParticleCanvas count={15} brightness={particleIntensity} />
        )}
        {!showWorkspace && <WorkspaceButton />}
      </div>
      <Updates />

      <OrphanWorkspaceBanner />

      {/* Terminal area */}
      {splitRoot && maximizedPanelId && findLeaf(splitRoot, maximizedPanelId) ? (
        <div className="split-panel--maximized-container">
          <SplitNodeView node={findLeaf(splitRoot, maximizedPanelId)!} />
        </div>
      ) : splitRoot ? (
        <PanelDragContext.Provider value={panelDragContextValue}>
          <SplitNodeView node={splitRoot} />
        </PanelDragContext.Provider>
      ) : activeQuickNotes && activeSessionId ? (
        <div className="split-panel split-panel--focused">
          <div className="split-panel-titlebar">
            <span className="split-panel-name">
              {activeQuickNotes.parentType === 'session'
                ? `Notes: ${sessions.find((s) => s.id === activeQuickNotes.parentId)?.name ?? 'Session'}`
                : `Notes: ${agentsList.find((a) => a.id === activeQuickNotes.parentId)?.name ?? 'Agent'}`}
            </span>
            <div className="split-panel-actions">
              {showSinglePanelSpotlightOff && (
                <button
                  type="button"
                  className="split-panel-action split-panel-action--mode"
                  title="Turn off Spotlight"
                  aria-label="Turn off Spotlight"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleSpotlightMode()
                  }}
                >
                  <EyeOffIcon />
                </button>
              )}
              <PanelActionsMenu items={activePanelMenuItems} />
              <button
                type="button"
                className="split-panel-close"
                aria-label="Close panel"
                title="Close panel (Ctrl+W)"
                onClick={() => {
                useQuickNotesStore.getState().removeNotePanel(activeQuickNotes.parentId)
                useSessionStore.setState({ activeSessionId: null })
              }}>&times;</button>
            </div>
          </div>
          <QuickNotesPanel panelSessionId={activeSessionId} />
        </div>
      ) : (activeSession || activeAgent) ? (
        <div className="split-panel split-panel--focused">
          <div className="split-panel-titlebar">
            <PanelHeaderInfo session={activeSession} agent={activeAgent} />
            <div className="split-panel-actions">
              {showSinglePanelSpotlightOff && (
                <button
                  type="button"
                  className="split-panel-action split-panel-action--mode"
                  title="Turn off Spotlight"
                  aria-label="Turn off Spotlight"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleSpotlightMode()
                  }}
                >
                  <EyeOffIcon />
                </button>
              )}
              <PanelActionsMenu items={activePanelMenuItems} />
              <button
                type="button"
                className="split-panel-close"
                aria-label="Close panel"
                title="Close panel (Ctrl+W)"
                onClick={() => {
                if (activeSession?.type === 'quick-terminal') {
                  void deleteSession(activeSession.id).catch(() => {
                    useToastStore.getState().addToast('Could not close the terminal. Please try again.', 'error')
                  })
                  return
                }
                useSessionStore.setState({ activeSessionId: null })
              }}>&times;</button>
            </div>
          </div>
          <TerminalPanel session={activeSession} agent={activeAgent} />
        </div>
      ) : showWorkspace ? (
        <WorkspaceOverview onClose={() => {
          setWorkspaceClosed(true)
          requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.workspace-trigger')?.focus())
        }} />
      ) : (
        <EmptyWindow animation={emptyAnimation} />
      )}
      {focusModeSessionId && (
        <FocusModeOverlay sessionId={focusModeSessionId} onClose={exitFocusMode} />
      )}
    </div>
  )
}
