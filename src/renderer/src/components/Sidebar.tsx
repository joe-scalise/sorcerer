import { useCallback, useRef, useEffect, useLayoutEffect, useState } from 'react'
import { ActionBar } from './ActionBar'
import { AgentTree } from './AgentTree'
import { getFeatures } from '../features'
import { ProjectTree } from './ProjectTree'
import { SidebarFooter } from './SidebarFooter'
import { getStatusLabel } from './StatusDot'
import { PanelLeftCloseIcon, BotIcon, SessionWindowIcon, ShellPromptIcon } from './icons'
import { useUIStore, getAllSessionIds, AGENT_PANE_MIN, SIDEBAR_DEFAULT, SIDEBAR_MIN, clampSidebarWidth } from '../stores/useUIStore'
import { useInboxStore } from '../stores/useInboxStore'
import { useRightPanelStore } from '../stores/useRightPanelStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { assignPanelToPopoutTarget } from '../utils/popoutSelection'
import { getProjectsInSidebarOrder } from '../utils/projectOrdering'

// The docked inbox already reserves 520px for the sidebar and terminal together.
// Keep 320px for the terminal, even while dragging either edge or restoring a layout.
export function sidebarWidthLimit(viewport: number, dockedInbox: number) {
  return clampSidebarWidth(Math.min(Math.floor(viewport * 0.4), viewport - dockedInbox - 320))
}

function useSidebarWidthLimit() {
  const inboxEnabled = useInboxStore(s => s.enabled)
  const notepadEnabled = useRightPanelStore(s => s.notepadEnabled)
  const rightPanelEnabled = inboxEnabled || notepadEnabled
  const [limit, setLimit] = useState(() => sidebarWidthLimit(window.innerWidth, 0))
  useLayoutEffect(() => {
    const inbox = rightPanelEnabled ? document.querySelector<HTMLElement>('.inbox-panel') : null
    const update = () => {
      const docked = inbox && getComputedStyle(inbox).position !== 'absolute'
      setLimit(sidebarWidthLimit(window.innerWidth, docked ? inbox.offsetWidth : 0))
    }
    update()
    const observer = inbox && new ResizeObserver(update)
    if (inbox && observer) observer.observe(inbox)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [rightPanelEnabled])
  return limit
}

export function Sidebar() {
  const {
    sidebarCollapsed, sidebarHidden, toggleSidebarCollapse, groupShadows,
    sidebarWidth, setSidebarWidth, agentPaneHeight, setAgentPaneHeight, searchQuery, searchOpen
  } = useUIStore()
  const maxWidth = useSidebarWidthLimit()
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const liveSidebarWidth = clampSidebarWidth(dragWidth ?? sidebarWidth, maxWidth)
  const [liveAgentPaneHeight, setLiveAgentPaneHeight] = useState(agentPaneHeight)
  const agents = useAgentStore((s) => s.agents)
  const agentGroups = useAgentStore((s) => s.groups)
  const showAgentPane = getFeatures().standaloneAgents && (agents.length > 0 || agentGroups.length > 0)

  const SNAP_THRESHOLD = 120
  const DEFAULT_WIDTH_SNAP = 20

  /* ---- Drag to resize ---- */
  const isResizing = useRef(false)
  const isAgentPaneResizing = useRef(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isAgentPaneResizing.current) {
      setLiveAgentPaneHeight(agentPaneHeight)
    }
  }, [agentPaneHeight])

  const getSidebarWidthWithSnap = useCallback((width: number, bypassSnap: boolean) => {
    const snap = !bypassSnap && Math.abs(width - SIDEBAR_DEFAULT) <= DEFAULT_WIDTH_SNAP
    return clampSidebarWidth(snap ? SIDEBAR_DEFAULT : width, maxWidth)
  }, [maxWidth])

  const resetWidth = () => setSidebarWidth(SIDEBAR_DEFAULT)
  const onResizeKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 1 : 16
    let width: number
    switch (e.key) {
      case 'ArrowLeft': width = liveSidebarWidth - step; break
      case 'ArrowRight': width = liveSidebarWidth + step; break
      case 'Home': width = SIDEBAR_MIN; break
      case 'End': width = maxWidth; break
      case 'Enter': e.preventDefault(); resetWidth(); return
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
    setSidebarWidth(clampSidebarWidth(width, maxWidth))
  }

  const onMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    isResizing.current = true
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [])

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!isResizing.current && !isAgentPaneResizing.current) return
      if (isResizing.current) {
        if (e.clientX < SNAP_THRESHOLD) {
          if (sidebarRef.current) {
            sidebarRef.current.style.opacity = '0.5'
          }
        } else {
          if (sidebarRef.current) {
            sidebarRef.current.style.opacity = ''
          }
          setDragWidth(getSidebarWidthWithSnap(e.clientX, e.altKey))
        }
      }
      if (isAgentPaneResizing.current && contentRef.current) {
        const contentRect = contentRef.current.getBoundingClientRect()
        const maxHeight = Math.max(AGENT_PANE_MIN, contentRect.height - 160)
        const nextHeight = Math.min(maxHeight, Math.max(AGENT_PANE_MIN, e.clientY - contentRect.top))
        setLiveAgentPaneHeight(nextHeight)
      }
    }
    const onMouseUp = (e: MouseEvent) => {
      const wasSidebarResizing = isResizing.current
      const wasAgentPaneResizing = isAgentPaneResizing.current
      if (!wasSidebarResizing && !wasAgentPaneResizing) return
      if (wasSidebarResizing) {
        isResizing.current = false
        if (sidebarRef.current) {
          sidebarRef.current.style.opacity = ''
        }
        setDragWidth(null)
        if (e.clientX < SNAP_THRESHOLD && !sidebarCollapsed) {
          toggleSidebarCollapse()
        } else {
          setSidebarWidth(getSidebarWidthWithSnap(e.clientX, e.altKey))
        }
      }
      if (wasAgentPaneResizing) {
        setAgentPaneHeight(liveAgentPaneHeight)
      }
      isAgentPaneResizing.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [getSidebarWidthWithSnap, setSidebarWidth, sidebarCollapsed, toggleSidebarCollapse, setAgentPaneHeight, liveAgentPaneHeight])

  useEffect(() => {
    const stop = () => {
      if (!isResizing.current && !isAgentPaneResizing.current) return
      isResizing.current = isAgentPaneResizing.current = false
      if (sidebarRef.current) sidebarRef.current.style.opacity = ''
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setDragWidth(null)
      setLiveAgentPaneHeight(agentPaneHeight)
    }
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('blur', stop)
      stop()
    }
  }, [agentPaneHeight, sidebarCollapsed, sidebarHidden])

  const onAgentPaneMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    isAgentPaneResizing.current = true
    document.body.style.cursor = 'row-resize'
    document.body.style.userSelect = 'none'
  }, [])

  // Keep the tree and its Git/health results across toggles. A cold start
  // with the icon rail still defers that work until the first expansion.
  const mode = sidebarCollapsed ? 'collapsed' : 'expanded'
  const [initialMode, setInitialMode] = useState<'collapsed' | 'expanded' | null>(mode)
  if (initialMode && (initialMode !== mode || (searchOpen && !sidebarCollapsed))) setInitialMode(null)
  if (sidebarHidden) return null

  return (
    <aside
      data-group-shadows={groupShadows || undefined}
      className={`sidebar${sidebarCollapsed ? ' sidebar--collapsed' : ''}${initialMode === null ? ' sidebar--settled' : ''}`}
      ref={sidebarRef}
      style={sidebarCollapsed ? undefined : { width: liveSidebarWidth, minWidth: liveSidebarWidth }}
    >
      <div className="titlebar stagger-1">
        <div className="titlebar-logo" aria-hidden="true" />
        {!sidebarCollapsed && <>
          <span className="titlebar-text">Sorcerer</span>
          <button className="sidebar-toggle-btn" onClick={toggleSidebarCollapse} aria-label="Collapse sidebar" title="Collapse sidebar (Ctrl+B)">
            <PanelLeftCloseIcon />
          </button>
        </>}
      </div>

      <ActionBar collapsed={sidebarCollapsed} />
      {sidebarCollapsed && <CollapsedTree />}
      {initialMode !== 'collapsed' && (
        <div className="sidebar-content" ref={contentRef} hidden={sidebarCollapsed || Boolean(searchQuery.trim())}>
          {showAgentPane && (
            <div className="sidebar-pane sidebar-pane--agents" style={{ height: liveAgentPaneHeight, minHeight: AGENT_PANE_MIN }}>
              <AgentTree />
            </div>
          )}
          {showAgentPane && <div className="sidebar-section-resize-handle" onMouseDown={onAgentPaneMouseDown} />}
          <div className="sidebar-pane sidebar-pane--projects">
            <ProjectTree />
          </div>
        </div>
      )}
      <SidebarFooter collapsed={sidebarCollapsed} width={liveSidebarWidth} />
      {!sidebarCollapsed && (
        <div className="sidebar-resize-handle" role="separator" tabIndex={0}
          aria-label="Resize sidebar" aria-orientation="vertical"
          aria-valuemin={SIDEBAR_MIN} aria-valuemax={maxWidth} aria-valuenow={liveSidebarWidth}
          title="Resize sidebar (double-click or press Enter to reset)"
          onMouseDown={onMouseDown} onDoubleClick={resetWidth} onKeyDown={onResizeKeyDown} />
      )}
    </aside>
  )
}

function CollapsedTree() {
  const { projects } = useProjectStore()
  const projectGroups = useProjectStore((s) => s.groups)
  const { sessions, activeSessionId, setActiveSession } = useSessionStore()
  const { agents } = useAgentStore()
  const splitRoot = useUIStore((s) => s.splitRoot)
  const projectTopLevelOrder = useUIStore((s) => s.projectTopLevelOrder)
  const splitIds = splitRoot ? getAllSessionIds(splitRoot) : []
  const orderedProjects = getProjectsInSidebarOrder(projects, projectGroups, projectTopLevelOrder)

  const btnClass = (id: string) => {
    const isActive = id === activeSessionId
    const isInSplit = !isActive && splitIds.includes(id)
    return `action-btn action-btn--icon collapsed-session-btn${isActive ? ' collapsed-session-btn--active' : ''}${isInSplit ? ' collapsed-session-btn--split' : ''}`
  }

  return (
    <div className="collapsed-tree">
      {/* Agents */}
      {getFeatures().standaloneAgents && agents.length > 0 && (
        <div className="collapsed-project-group">
          {agents.map((a) => (
            <button
              key={a.id}
              title={`${a.name} (${getStatusLabel(a.status)})`}
              aria-label={a.name}
              aria-description={getStatusLabel(a.status)}
              data-status={a.status}
              aria-current={a.id === activeSessionId}
              className={btnClass(a.id)}
              onClick={async () => {
                if (await assignPanelToPopoutTarget(a.id)) return
                setActiveSession(a.id)
              }}
            >
              <BotIcon />
            </button>
          ))}
        </div>
      )}
      {/* Projects */}
      {orderedProjects.map((p) => {
        const projectSessions = sessions.filter((s) => s.project_id === p.id && s.status !== 'deleted' && s.status !== 'archived')
        if (projectSessions.length === 0) return null
        return (
          <div key={p.id} className="collapsed-project-group">
            {projectSessions.map((s) => (
              <button
                key={s.id}
                title={`${s.name} (${getStatusLabel(s.status)})`}
                aria-label={s.name}
                aria-description={getStatusLabel(s.status)}
                data-status={s.status}
                aria-current={s.id === activeSessionId}
                className={btnClass(s.id)}
                onClick={async () => {
                  if (await assignPanelToPopoutTarget(s.id)) return
                  setActiveSession(s.id)
                }}
              >
                {s.type === 'quick-terminal'
                  ? <ShellPromptIcon />
                  : <SessionWindowIcon />
                }
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}
