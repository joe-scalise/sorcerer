import { useEffect, useEffectEvent, useRef, useState, useCallback, type ReactElement } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { getApi } from './api/client'
import { observeTerminalSize } from './utils/terminalSizing'
import { handleShiftEnterKeyEvent, supportsMultilineShiftEnter } from './utils/terminalKeyboard'
import {
  createTerminalLinkHandler,
  createTerminalLinkTooltip,
  createWebLinkProvider
} from './utils/terminalLinks'
import { sameLocalPath } from '../../shared/worktree-branch'
import { getFeatures } from './features'
import { getAppliedTheme, getThemeById, applyTheme, toXtermTheme } from './themes'
import { GitBranchIcon, TerminalIcon, BotIcon, NotesIcon, SplitHorizontalIcon, SplitVerticalIcon, BalanceLayoutIcon, MaximizeIcon, MinimizeIcon, EyeIcon } from './components/icons'
import { PanelActionsMenu, type PanelActionMenuItem } from './components/PanelActionsMenu'
import { QuickNotesPanel, parseQuickNotesPanelId } from './components/QuickNotesPanel'
import { ExternalLinkDialog } from './components/dialogs/ExternalLinkDialog'
import { ToastContainer } from './components/Toast'
import { useQuickNotesStore } from './stores/useQuickNotesStore'
import { findLeaf, findLeafBySession, getAllSessionIds, getFirstLeaf, useUIStore } from './stores/useUIStore'
import { balanceLayout, insertSplit, pruneLayout, resizeSplit } from './utils/splitLayout'
import { SplitContainer } from './components/SplitContainer'
import { AsciiBolt } from './components/EmptyWindow'
import { ParticleCanvas } from './components/ParticleCanvas'
import { useAnimationSettings } from './hooks/useAnimationSettings'
import type { SorcererTheme } from './themes'
import type { Agent, Project, Session, SplitLeaf, SplitNode } from './types'
import '@xterm/xterm/css/xterm.css'

interface PopoutParams {
  panelType: string
  panelId: string
  entityName: string
  themeId: string
  windowId: string
  projectName?: string
  branch?: string
}

type EntityMap = {
  sessions: Session[]
  agents: Agent[]
  projects: Project[]
}

let splitIdCounter = 0
function nextSplitId(): string { return `pw_${++splitIdCounter}` }

function parsePopoutParams(): PopoutParams | null {
  const params = new URLSearchParams(window.location.search)
  const popout = params.get('popout')
  const windowId = params.get('windowId')
  if (!popout || !windowId) return null
  const colonIdx = popout.indexOf(':')
  if (colonIdx === -1) return null
  return {
    panelType: popout.slice(0, colonIdx),
    panelId: popout.slice(colonIdx + 1),
    windowId,
    entityName: params.get('name') || 'Sorcerer',
    themeId: params.get('theme') || 'default',
    projectName: params.get('project') || undefined,
    branch: params.get('branch') || undefined
  }
}

function updateLeafPanel(node: SplitNode, leafId: string, panelId: string | null): SplitNode {
  if (node.type === 'leaf' && node.id === leafId) return { ...node, sessionId: panelId }
  if (node.type === 'leaf') return node
  return {
    ...node,
    children: [
      updateLeafPanel(node.children[0], leafId, panelId),
      updateLeafPanel(node.children[1], leafId, panelId)
    ]
  }
}

function clearPanelFromTree(node: SplitNode, panelId: string): SplitNode {
  if (node.type === 'leaf') return node.sessionId === panelId ? { ...node, sessionId: null } : node
  return {
    ...node,
    children: [
      clearPanelFromTree(node.children[0], panelId),
      clearPanelFromTree(node.children[1], panelId)
    ]
  }
}

function assignLeafPanel(node: SplitNode, leafId: string, panelId: string | null): SplitNode {
  if (panelId === null) return updateLeafPanel(node, leafId, null)
  return updateLeafPanel(clearPanelFromTree(node, panelId), leafId, panelId)
}

function buildTitleForPanel(panelId: string, data: EntityMap): string {
  if (panelId.startsWith('quicknotes:')) {
    const parsed = parseQuickNotesPanelId(panelId)
    if (!parsed) return 'Notes'
    if (parsed.parentType === 'session') {
      const session = data.sessions.find((entry) => entry.id === parsed.parentId)
      return `Notes: ${session?.name ?? 'Session'}`
    }
    const agent = data.agents.find((entry) => entry.id === parsed.parentId)
    return `Notes: ${agent?.name ?? 'Agent'}`
  }

  const session = data.sessions.find((entry) => entry.id === panelId)
  if (session) return session.name
  const agent = data.agents.find((entry) => entry.id === panelId)
  if (agent) return agent.name
  return 'Sorcerer'
}

function PanelHeaderInfo({ panelId, data }: { panelId: string | null; data: EntityMap }) {
  if (!panelId) return <span className="split-panel-name">Empty</span>
  if (panelId.startsWith('quicknotes:')) {
    return <span className="split-panel-name">{buildTitleForPanel(panelId, data)}</span>
  }

  const session = data.sessions.find((entry) => entry.id === panelId)
  if (!session) {
    const agent = data.agents.find((entry) => entry.id === panelId)
    return (
      <span className="split-panel-name">
        <BotIcon style={{ width: 12, height: 12, opacity: 0.5, flexShrink: 0 }} />
        {agent?.name ?? 'Unknown'}
      </span>
    )
  }

  const project = data.projects.find((entry) => entry.id === session.project_id)
  const isMainRepo = sameLocalPath(session.worktree_path, project?.path)
  const branchTitle = isMainRepo && session.branch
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
            <span className="tree-meta-badge" title={branchTitle}>
              direct
            </span>
          )}
          <span className="split-panel-branch" title={branchTitle}>
            <GitBranchIcon />
            {session.branch}
          </span>
        </>
      )}
    </span>
  )
}

export function PopoutTerminal({ sessionId, sessionType, onExited, focusRequest = 0 }: {
  sessionId: string
  sessionType?: Session['type']
  onExited: () => void
  focusRequest?: number | null
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<{ terminal: Terminal; fitAddon: FitAddon } | null>(null)
  const onExitedRef = useRef(onExited)
  const sessionTypeRef = useRef(sessionType)

  useEffect(() => {
    onExitedRef.current = onExited
  }, [onExited])

  useEffect(() => {
    sessionTypeRef.current = sessionType
  }, [sessionType])

  useEffect(() => {
    if (!containerRef.current) return

    let disposed = false
    let fontChanged = false

    const theme = getAppliedTheme()
    let terminalRef: Terminal | undefined
    const tooltip = createTerminalLinkTooltip(() => terminalRef?.element ?? containerRef.current)
    const linkHandler = createTerminalLinkHandler({
      onActivateUrl: (url) => useUIStore.getState().requestOpenExternalLink(url),
      onHoverUrl: (event, url) => tooltip.show(event, url),
      onLeaveUrl: () => tooltip.hide()
    })

    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorInactiveStyle: 'none',
      fontSize: 13,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Consolas', monospace",
      drawBoldTextInBrightColors: false,
      theme: toXtermTheme(theme),
      allowTransparency: false,
      scrollback: 3000,
      lineHeight: 1.2,
      linkHandler
    })
    terminalRef = terminal
    const linkProviderDisposable = terminal.registerLinkProvider?.(createWebLinkProvider(terminal, linkHandler))

    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.open(containerRef.current)
    termRef.current = { terminal, fitAddon }

    const sizing = observeTerminalSize(containerRef.current, terminal, fitAddon, (cols, rows) => {
      getApi().terminal.resize(sessionId, cols, rows)
    })
    const applyFontSize = (size: number) => {
      if (!Number.isFinite(size) || size <= 0 || size === terminal.options.fontSize) return
      terminal.options.fontSize = size
      sizing.fit()
    }
    const onFontSizeChange = (event: Event) => {
      fontChanged = true
      applyFontSize((event as CustomEvent<number>).detail)
    }
    window.addEventListener('sorcerer:fontSizeChange', onFontSizeChange)
    getApi().settings.get('terminalFontSize').then((v: string | undefined) => {
      if (!disposed && !fontChanged && v) applyFontSize(Number(v))
    })

    terminal.onData((data) => {
      getApi().terminal.write(sessionId, data)
    })

    terminal.onSelectionChange(() => {
      const selection = terminal.getSelection()
      if (selection) navigator.clipboard.writeText(selection).catch(() => {})
    })

    terminal.attachCustomKeyEventHandler((e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'v' && e.type === 'keydown') {
        e.preventDefault()
        navigator.clipboard.readText().then((text) => {
          if (text) terminal.paste(text)
        }).catch(() => {})
        return false
      }
      const shiftEnter = handleShiftEnterKeyEvent(e, {
        enabled: supportsMultilineShiftEnter(sessionTypeRef.current),
        write: (data) => getApi().terminal.write(sessionId, data)
      })
      if (shiftEnter !== null) return shiftEnter
      return true
    })

    const unsubData = getApi().terminal.onData(sessionId, (data: string) => {
      terminal.write(data)
    })
    const unsubExit = getApi().terminal.onExit(sessionId, (exitCode: number) => {
      terminal.writeln(`\r\n\x1b[90m[Process exited with code ${exitCode}]\x1b[0m`)
      onExitedRef.current()
    })

    return () => {
      disposed = true
      window.removeEventListener('sorcerer:fontSizeChange', onFontSizeChange)
      linkProviderDisposable?.dispose()
      tooltip.dispose()
      sizing.dispose()
      unsubData()
      unsubExit()
      terminal.dispose()
      termRef.current = null
    }
  }, [sessionId])

  useEffect(() => {
    if (focusRequest === null) return
    const frame = requestAnimationFrame(() => termRef.current?.terminal.focus())
    return () => cancelAnimationFrame(frame)
  }, [sessionId, focusRequest])

  useEffect(() => {
    const handler = (e: Event) => {
      const theme = (e as CustomEvent<SorcererTheme>).detail
      if (!theme || !termRef.current) return
      termRef.current.terminal.options.theme = toXtermTheme(theme)
    }
    window.addEventListener('sorcerer:themeChange', handler)
    return () => window.removeEventListener('sorcerer:themeChange', handler)
  }, [])

  return (
    <div className="terminal-container">
      <div ref={containerRef} className="terminal-xterm popout-terminal" />
    </div>
  )
}

function PopoutLeafContent({
  panelId,
  data,
  focusRequest,
  onStarted,
  onExited,
}: {
  panelId: string
  data: EntityMap
  focusRequest: number | null
  onStarted: (panelId: string, status: string, pid: number | null) => void
  onExited: (panelId: string) => void
}) {
  if (panelId.startsWith('quicknotes:')) {
    return <QuickNotesPanel panelSessionId={panelId} />
  }

  const session = data.sessions.find((entry) => entry.id === panelId)
  const agent = !session ? data.agents.find((entry) => entry.id === panelId) : undefined
  const activeItem = session || agent

  if (!activeItem) {
    return (
      <div className="terminal-placeholder">
        <TerminalIcon className="terminal-placeholder-icon" />
        <div className="terminal-placeholder-text">Panel target not found.</div>
      </div>
    )
  }

  if (activeItem.status === 'active') {
    return (
      <PopoutTerminal
        key={activeItem.pid ?? activeItem.id}
        sessionId={activeItem.id}
        sessionType={session?.type}
        focusRequest={focusRequest}
        onExited={() => onExited(activeItem.id)}
      />
    )
  }

  if (session?.type === 'quick-terminal') {
    return (
      <div className="terminal-placeholder">
        <TerminalIcon className="terminal-placeholder-icon" />
        <div className="terminal-placeholder-text">Terminal has ended.</div>
        <div className="terminal-action-row">
          <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={async () => {
            const restarted = await getApi().session.restart(session.id)
            if (restarted) onStarted(session.id, restarted.status, restarted.pid ?? null)
          }}>
            Restart
          </button>
        </div>
      </div>
    )
  }

  if (session) {
    return (
      <div className="terminal-placeholder">
        <TerminalIcon className="terminal-placeholder-icon" />
        <div className="terminal-placeholder-text">Session <strong>{session.name}</strong> has ended.</div>
        <div className="terminal-action-row">
          <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={async () => {
            const resumed = await getApi().session.resume(session.id)
            if (resumed) onStarted(session.id, resumed.status, resumed.pid ?? null)
          }}>
            Resume
          </button>
          <button className="terminal-restart-btn" onClick={async () => {
            const restarted = await getApi().session.restart(session.id)
            if (restarted) onStarted(session.id, restarted.status, restarted.pid ?? null)
          }}>
            New Session
          </button>
        </div>
      </div>
    )
  }

  const isAutonomous = !!agent?.mission
  return (
    <div className="terminal-placeholder">
      <BotIcon className="terminal-placeholder-icon" />
      <div className="terminal-placeholder-text">Agent <strong>{agent?.name}</strong> has {isAutonomous ? 'stopped' : 'ended'}.</div>
      <div className="terminal-action-row">
        {isAutonomous ? (
          <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={async () => {
            await getApi().agent.start(agent!.id)
            onStarted(agent!.id, 'active', null)
          }}>
            Restart Mission
          </button>
        ) : (
          <>
            <button className="terminal-restart-btn terminal-restart-btn--primary" onClick={async () => {
              await getApi().agent.resume(agent!.id)
              onStarted(agent!.id, 'active', null)
            }}>
              Resume
            </button>
            <button className="terminal-restart-btn" onClick={async () => {
              await getApi().agent.restart(agent!.id)
              onStarted(agent!.id, 'active', null)
            }}>
              New Session
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function PopoutWorkspace({ params }: { params: PopoutParams }) {
  const { emptyAnimation } = useAnimationSettings()
  const [data, setData] = useState<EntityMap>({ sessions: [], agents: [], projects: [] })
  const [splitRoot, setSplitRoot] = useState<SplitNode>(() => ({
    type: 'leaf',
    id: nextSplitId(),
    sessionId: params.panelId
  }))
  // Moving a divider must not refetch sessions or resync panel ownership over IPC.
  const selectPanelIds = useShallow(getAllSessionIds)
  const panelIds = selectPanelIds(splitRoot)
  const [focusedPanelId, setFocusedPanelId] = useState(splitRoot.id)
  const [focusRequest, setFocusRequest] = useState(0)
  const [maximizedPanelId, setMaximizedPanelId] = useState<string | null>(null)
  const [spotlightMode, setSpotlightMode] = useState(false)
  const loadInFlightRef = useRef(false)
  const reloadQueuedRef = useRef(false)
  const queuedPanelIdsRef = useRef<string[] | null>(null)

  const loadEntities = useCallback(async (ids = panelIds.length ? panelIds : [params.panelId]) => {
    if (loadInFlightRef.current) {
      reloadQueuedRef.current = true
      queuedPanelIdsRef.current = ids
      return
    }

    loadInFlightRef.current = true
    try {
      const { sessions, agents, projects } = await getApi().popout.getEntities(ids)
      setData({ sessions, agents, projects })
    } finally {
      loadInFlightRef.current = false
      if (reloadQueuedRef.current) {
        reloadQueuedRef.current = false
        const nextQueuedIds = queuedPanelIdsRef.current
        queuedPanelIdsRef.current = null
        void loadEntities(nextQueuedIds ?? undefined)
      }
    }
  }, [params.panelId, panelIds])

  useEffect(() => {
    void loadEntities()
    const interval = setInterval(() => {
      if (!document.hidden) {
        void loadEntities()
      }
    }, 5000)
    const handleWindowFocus = () => { void loadEntities() }
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void loadEntities()
      }
    }
    window.addEventListener('focus', handleWindowFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', handleWindowFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [loadEntities])

  useEffect(() => {
    void getApi().popout.syncPanels(params.windowId, panelIds)
  }, [params.windowId, panelIds])

  const readyForSelection = findLeaf(splitRoot, focusedPanelId)?.sessionId === null
  useEffect(() => {
    void getApi().popout.setSelectionTargetReady(params.windowId, readyForSelection)
    return () => {
      void getApi().popout.setSelectionTargetReady(params.windowId, false)
    }
  }, [params.windowId, readyForSelection, focusedPanelId])

  const focusPanel = useEffectEvent((panelId: string) => {
    const leaf = findLeafBySession(splitRoot, panelId)
    if (!leaf) return
    // The target may be idle. Never leave input attached to the previous PTY.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setFocusedPanelId(leaf.id)
    setMaximizedPanelId(current => current ? leaf.id : null)
    setFocusRequest(previous => previous + 1)
  })
  useEffect(() => getApi().popout.onFocusPanel(id => focusPanel(id)), [])

  useEffect(() => {
    const unsubAssign = getApi().popout.onAssignPanel((panelId: string) => {
      setSplitRoot((current) => {
        const focusedLeaf = findLeaf(current, focusedPanelId)
        if (!focusedLeaf || focusedLeaf.sessionId !== null) return current
        return assignLeafPanel(current, focusedLeaf.id, panelId)
      })
    })
    const unsubUpdated = getApi().popout.onSessionUpdated((panelId, status, pid, session) => {
      setData((current) => ({
        ...current,
        sessions: current.sessions.map((entry) => entry.id === panelId && session ? session : entry),
        agents: current.agents.map((entry) => entry.id === panelId ? { ...entry, status: status as any, pid } : entry)
      }))
    })
    return () => {
      unsubAssign()
      unsubUpdated()
    }
  }, [focusedPanelId])

  useEffect(() => {
    const title = buildTitleForPanel(panelIds[0] || params.panelId, data)
    document.title = panelIds.length > 1
      ? `${title} +${panelIds.length - 1} — Sorcerer`
      : `${title} — Sorcerer`
  }, [data, params.panelId, panelIds])

  const updateSessionState = (panelId: string, status: string, pid: number | null) => {
    // Session exits are published by the main process after persistence.
    if (status !== 'idle' || !data.sessions.some(s => s.id === panelId)) {
      getApi().popout.notifySessionUpdated(panelId, status, pid)
    }
    void loadEntities()
  }

  const splitFocused = (leafId: string, direction: 'horizontal' | 'vertical', panelId: string) => {
    const focused = findLeaf(splitRoot, leafId)
    if (!focused) return
    const newLeaf: SplitLeaf = {
      type: 'leaf', id: nextSplitId(), sessionId: focused.sessionId === panelId ? null : panelId
    }
    const branchId = nextSplitId()
    setSplitRoot(current => insertSplit(current, leafId, direction, newLeaf, branchId))
    setFocusedPanelId(newLeaf.id)
    setMaximizedPanelId(null)
  }

  const closeLeaf = async (leafId: string, panelId: string | null) => {
    if (panelId?.startsWith('quicknotes:')) {
      const parsed = parseQuickNotesPanelId(panelId)
      if (parsed) useQuickNotesStore.getState().removeNotePanel(parsed.parentId)
    }
    const session = panelId ? data.sessions.find((entry) => entry.id === panelId) : null
    if (session?.type === 'quick-terminal') {
      await getApi().session.delete(session.id)
      void loadEntities()
    }

    setSplitRoot((current) => {
      const result = pruneLayout(current, leaf => leaf.id !== leafId)
      if (!result) {
        window.close()
        return current
      }
      if (result.type === 'leaf') {
        setFocusedPanelId(result.id)
        setMaximizedPanelId(null)
        return result
      }
      if (focusedPanelId === leafId) {
        setFocusedPanelId(getFirstLeaf(result).id)
      }
      if (maximizedPanelId === leafId) {
        setMaximizedPanelId(null)
      }
      return result
    })
  }

  const setPanelId = (leafId: string, panelId: string | null) => {
    setSplitRoot((current) => assignLeafPanel(current, leafId, panelId))
  }

  const renderNode = (node: SplitNode): ReactElement => {
    if (node.type === 'leaf') {
      const isFocused = focusedPanelId === node.id
      const isDimmedBySpotlight = spotlightMode && !!focusedPanelId && !isFocused
      const panelId = node.sessionId
      const isEmpty = panelId === null
      const isQuickNotes = !!panelId?.startsWith('quicknotes:')
      const session = panelId && !isQuickNotes ? data.sessions.find((entry) => entry.id === panelId) : undefined
      const agent = panelId && !isQuickNotes && !session ? data.agents.find((entry) => entry.id === panelId) : undefined

      const fillEmptyOrSplit = (nextPanelId: string) => {
        const focusedLeaf = findLeaf(splitRoot, focusedPanelId)
        if (focusedLeaf && focusedLeaf.sessionId === null) {
          setPanelId(focusedLeaf.id, nextPanelId)
          return focusedLeaf.id
        }
        splitFocused(node.id, 'horizontal', nextPanelId)
        return null
      }

      const openQuickNotes = (parentId: string, parentType: 'session' | 'agent') => {
        const notePanelId = `quicknotes:${parentType}:${parentId}`
        useQuickNotesStore.getState().addNotePanel(parentId)
        const filledLeafId = fillEmptyOrSplit(notePanelId)
        if (filledLeafId) setFocusedPanelId(filledLeafId)
      }

      const panelMenuItems: PanelActionMenuItem[] = []
      if (session && session.type !== 'quick-terminal') {
        panelMenuItems.push(
          {
            label: 'Open Quick Notes',
            icon: <NotesIcon />,
            action: () => openQuickNotes(session.id, 'session')
          },
          {
            label: 'Open Quick Terminal',
            icon: <TerminalIcon />,
            action: async () => {
              const quickTerminal = await getApi().session.createQuickTerminal(session.id)
              if (!quickTerminal) return
              await loadEntities()
              const leafId = fillEmptyOrSplit(quickTerminal.id)
              if (leafId) setFocusedPanelId(leafId)
            }
          }
        )
      }
      if (agent) {
        panelMenuItems.push(
          {
            label: 'Open Quick Notes',
            icon: <NotesIcon />,
            action: () => openQuickNotes(agent.id, 'agent')
          },
          {
            label: 'Open Quick Terminal',
            icon: <TerminalIcon />,
            action: async () => {
              const quickTerminal = await getApi().agent.createQuickTerminal(agent.id)
              if (!quickTerminal) return
              await loadEntities()
              const leafId = fillEmptyOrSplit(quickTerminal.id)
              if (leafId) setFocusedPanelId(leafId)
            }
          }
        )
      }
      if (panelMenuItems.length > 0 && panelId) {
        panelMenuItems.push({ type: 'separator' })
      }
      if (panelId) {
        panelMenuItems.push(
          {
            label: 'Split Right',
            icon: <SplitHorizontalIcon />,
            action: () => splitFocused(node.id, 'horizontal', panelId)
          },
          {
            label: 'Split Down',
            icon: <SplitVerticalIcon />,
            action: () => splitFocused(node.id, 'vertical', panelId)
          }
        )
      }
      if (splitRoot.type === 'split') {
        panelMenuItems.push({
          label: 'Balance Layout',
          icon: <BalanceLayoutIcon />,
          action: () => {
            setSplitRoot(balanceLayout)
            setMaximizedPanelId(null)
          }
        })
      }
      if (panelMenuItems.length > 0) {
        panelMenuItems.push({ type: 'separator' })
      }
      panelMenuItems.push(
        {
          label: spotlightMode ? 'Turn off Spotlight' : 'Spotlight',
          icon: <EyeIcon />,
          active: spotlightMode,
          action: () => {
            setFocusedPanelId(node.id)
            setSpotlightMode((current) => !current)
          }
        },
        {
          label: maximizedPanelId === node.id ? 'Restore' : 'Maximize',
          icon: maximizedPanelId === node.id ? <MinimizeIcon /> : <MaximizeIcon />,
          active: maximizedPanelId === node.id,
          action: () => setMaximizedPanelId((current) => current === node.id ? null : node.id)
        }
      )

      return (
        <div className={`split-panel ${isFocused ? 'split-panel--focused' : ''} ${isDimmedBySpotlight ? 'split-panel--spotlight-dimmed' : ''}`} onClick={() => setFocusedPanelId(node.id)}>
          <div className="split-panel-titlebar">
            <PanelHeaderInfo panelId={panelId} data={data} />
            <div className="split-panel-actions">
              <PanelActionsMenu items={panelMenuItems} />
              <button
                type="button"
                className="split-panel-close"
                aria-label="Close panel"
                title="Close panel"
                onClick={(e) => {
                  e.stopPropagation()
                  void closeLeaf(node.id, panelId)
                }}
              >&times;</button>
            </div>
          </div>
          <div className="split-panel-body">
            {isEmpty ? (
              <div className="terminal-placeholder terminal-placeholder--empty">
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
                  {getFeatures().standaloneAgents ? 'Click a session, agent, or notes entry in the sidebar to open it here' : 'Click a session or notes entry in the sidebar to open it here'}
                </div>
              </div>
            ) : (
              <PopoutLeafContent
                panelId={panelId!}
                data={data}
                focusRequest={isFocused ? focusRequest : null}
                onStarted={updateSessionState}
                onExited={(id) => updateSessionState(id, 'idle', null)}
              />
            )}
          </div>
        </div>
      )
    }

    return (
      <SplitContainer node={node} onResize={(id, ratio) => setSplitRoot(current => resizeSplit(current, id, ratio))}>
        {renderNode(node.children[0])}
        {renderNode(node.children[1])}
      </SplitContainer>
    )
  }

  const maximizedLeaf = maximizedPanelId ? findLeaf(splitRoot, maximizedPanelId) : null
  return (
    <div className="popout-shell">
      <div className="main-titlebar" />
      {maximizedLeaf ? (
        <div className="split-panel--maximized-container">{renderNode(maximizedLeaf)}</div>
      ) : (
        renderNode(splitRoot)
      )}
      <ToastContainer />
      <ExternalLinkDialog />
    </div>
  )
}

export function PopoutApp() {
  const [params] = useState(() => parsePopoutParams())

  useEffect(() => {
    if (params?.themeId) {
      applyTheme(getThemeById(params.themeId), { broadcast: false })
    }
  }, [params?.themeId])

  useEffect(() => {
    const unsub = getApi().popout.onThemeUpdate((themeId: string) => {
      applyTheme(getThemeById(themeId), { broadcast: false })
    })
    return () => { unsub() }
  }, [])

  if (!params) {
    return <div className="popout-error">Invalid popout parameters</div>
  }

  if (params.panelType === 'terminal') {
    return <PopoutWorkspace params={params} />
  }

  return <div className="popout-error">Unknown panel type: {params.panelType}</div>
}
