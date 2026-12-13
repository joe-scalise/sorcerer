import { useCallback, useRef, useEffect, useState } from 'react'
import { ActionBar } from './ActionBar'
import { SearchBar } from './SearchBar'
import { AgentTree } from './AgentTree'
import { getFeatures } from '../features'
import { ProjectTree } from './ProjectTree'
import { SidebarFooter, PinnedStats, useStatsPinned } from './SidebarFooter'
import { getStatusLabel } from './StatusDot'
import { PanelLeftCloseIcon, BotIcon, SessionWindowIcon, ShellPromptIcon } from './icons'
import { useUIStore, getAllSessionIds, AGENT_PANE_MIN, SIDEBAR_DEFAULT } from '../stores/useUIStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { assignPanelToPopoutTarget } from '../utils/popoutSelection'
import { getProjectsInSidebarOrder } from '../utils/projectOrdering'

export function Sidebar() {
  const {
    sidebarCollapsed, sidebarHidden, toggleSidebarCollapse,
    sidebarWidth, setSidebarWidth, agentPaneHeight, setAgentPaneHeight, searchQuery
  } = useUIStore()
  const [liveSidebarWidth, setLiveSidebarWidth] = useState(sidebarWidth)
  const [liveAgentPaneHeight, setLiveAgentPaneHeight] = useState(agentPaneHeight)
  const { pinned, togglePin } = useStatsPinned()
  const agents = useAgentStore((s) => s.agents)
  const agentGroups = useAgentStore((s) => s.groups)
  const showAgentPane = getFeatures().standaloneAgents && (agents.length > 0 || agentGroups.length > 0 || searchQuery.trim().length > 0)

  const SNAP_THRESHOLD = 120
  const DEFAULT_WIDTH_SNAP = 20

  /* ---- Drag to resize ---- */
  const isResizing = useRef(false)
  const isAgentPaneResizing = useRef(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!isResizing.current) {
      setLiveSidebarWidth(sidebarWidth)
    }
  }, [sidebarWidth])

  useEffect(() => {
    if (!isAgentPaneResizing.current) {
      setLiveAgentPaneHeight(agentPaneHeight)
    }
  }, [agentPaneHeight])

  const getSidebarWidthWithSnap = useCallback((width: number, bypassSnap: boolean) => {
    if (!bypassSnap && Math.abs(width - SIDEBAR_DEFAULT) <= DEFAULT_WIDTH_SNAP) {
      return SIDEBAR_DEFAULT
    }
    return width
  }, [])

  const onMouseDown = useCallback((e: React.MouseEvent) => {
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
          setLiveSidebarWidth(getSidebarWidthWithSnap(e.clientX, e.altKey))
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
        if (e.clientX < SNAP_THRESHOLD && !sidebarCollapsed) {
          setLiveSidebarWidth(sidebarWidth)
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
  }, [getSidebarWidthWithSnap, setSidebarWidth, sidebarWidth, sidebarCollapsed, toggleSidebarCollapse, setAgentPaneHeight, liveAgentPaneHeight])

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
  if (initialMode && initialMode !== mode) setInitialMode(null)
  if (sidebarHidden) return null

  return (
    <aside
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
      {sidebarCollapsed ? <CollapsedTree /> : <SearchBar />}
      {initialMode !== 'collapsed' && (
        <div className="sidebar-content" ref={contentRef} hidden={sidebarCollapsed}>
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
      {!sidebarCollapsed && pinned && <PinnedStats />}
      <SidebarFooter collapsed={sidebarCollapsed} width={liveSidebarWidth} pinned={pinned} togglePin={togglePin} />
      {!sidebarCollapsed && <div className="sidebar-resize-handle" onMouseDown={onMouseDown} />}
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
