import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { useInboxStore } from '../stores/useInboxStore'
import { useNotepadStore } from '../stores/useNotepadStore'
import { useRightPanelStore, type RightPanelTool } from '../stores/useRightPanelStore'
import { InboxPanelContent } from './InboxPanel'
import { NotepadPanel } from './NotepadPanel'
import { InboxIcon, NotepadIcon } from './icons'
import '../styles/inbox.css'

export function RightCompanionPanel() {
  const inboxEnabled = useInboxStore((s) => s.enabled)
  const collapsed = useInboxStore((s) => s.collapsed)
  const storeWidth = useInboxStore((s) => s.width)
  const setWidth = useInboxStore((s) => s.setWidth)
  const loadInboxItems = useInboxStore((s) => s.loadItems)
  const openCount = useInboxStore((s) => s.items.filter((item) => item.status === 'open').length)

  const notepadEnabled = useRightPanelStore((s) => s.notepadEnabled)
  const activeTool = useRightPanelStore((s) => s.activeTool)
  const openTool = useRightPanelStore((s) => s.openTool)
  const collapsePanel = useRightPanelStore((s) => s.collapse)

  const loadNotes = useNotepadStore((s) => s.loadNotes)
  const noteCount = useNotepadStore((s) => s.notes.length)

  const inboxToggleRef = useRef<HTMLButtonElement>(null)
  const notepadToggleRef = useRef<HTMLButtonElement>(null)
  const resizing = useRef(false)
  const [liveWidth, setLiveWidth] = useState(storeWidth)
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth)
  const maxWidth = Math.max(280, Math.min(800, viewportWidth - (viewportWidth <= 900 ? 52 : 520)))
  const width = Math.min(liveWidth, maxWidth)

  const bothEnabled = inboxEnabled && notepadEnabled
  const effectiveTool: RightPanelTool =
    activeTool === 'notepad'
      ? (notepadEnabled ? 'notepad' : 'inbox')
      : (inboxEnabled ? 'inbox' : 'notepad')

  useEffect(() => {
    if (inboxEnabled) void loadInboxItems()
  }, [inboxEnabled, loadInboxItems])

  useEffect(() => {
    if (notepadEnabled) void loadNotes()
  }, [notepadEnabled, loadNotes])

  useEffect(() => {
    if (!resizing.current) setLiveWidth(storeWidth)
  }, [storeWidth])

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth)
    const onMove = (event: MouseEvent) => {
      if (resizing.current) setLiveWidth(Math.max(280, Math.min(maxWidth, window.innerWidth - event.clientX)))
    }
    const onUp = (event: MouseEvent) => {
      if (!resizing.current) return
      resizing.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      setWidth(Math.max(280, Math.min(maxWidth, window.innerWidth - event.clientX)))
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (resizing.current) {
        resizing.current = false
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
      }
    }
  }, [maxWidth, setWidth, inboxEnabled, notepadEnabled, collapsed])

  const handleCollapse = () => {
    const closingTool = effectiveTool
    collapsePanel()
    requestAnimationFrame(() => {
      if (!useInboxStore.getState().collapsed) return
      if (closingTool === 'notepad') notepadToggleRef.current?.focus()
      else inboxToggleRef.current?.focus()
    })
  }

  if (!inboxEnabled && !notepadEnabled) return null

  const switcher = bothEnabled ? (
    <div className="right-panel-switcher" role="tablist" aria-label="Companion panel">
      <button
        type="button"
        role="tab"
        aria-selected={effectiveTool === 'inbox'}
        aria-label={`Inbox${openCount ? ` (${openCount} open)` : ''}`}
        className={effectiveTool === 'inbox' ? 'is-selected' : ''}
        onClick={() => openTool('inbox')}
      >
        <InboxIcon aria-hidden="true" />
        <span>Inbox</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={effectiveTool === 'notepad'}
        aria-label={`Notepad${noteCount ? ` (${noteCount} ${noteCount === 1 ? 'note' : 'notes'})` : ''}`}
        className={effectiveTool === 'notepad' ? 'is-selected' : ''}
        onClick={() => openTool('notepad')}
      >
        <NotepadIcon aria-hidden="true" />
        <span>Notepad</span>
      </button>
    </div>
  ) : undefined

  const panelLabel = effectiveTool === 'notepad' ? 'Notepad' : 'Personal inbox'

  return (
    <aside
      className={`inbox-panel${collapsed ? ' inbox-panel--collapsed' : ''}`}
      style={{ '--inbox-width': `${width}px` } as CSSProperties}
      aria-label={panelLabel}
      data-right-panel=""
      data-inbox={inboxEnabled ? '' : undefined}
      data-notepad={notepadEnabled ? '' : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !(event.target instanceof HTMLSelectElement)) {
          event.preventDefault()
          event.stopPropagation()
          handleCollapse()
        }
      }}
    >
      {!collapsed && (
        <div
          className="inbox-resize-handle"
          role="separator"
          aria-label="Resize companion panel"
          aria-orientation="vertical"
          aria-valuemin={280}
          aria-valuemax={maxWidth}
          aria-valuenow={width}
          tabIndex={0}
          onMouseDown={(event) => {
            if (event.button !== 0) return
            event.preventDefault()
            resizing.current = true
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          onDoubleClick={() => setWidth(320)}
          onKeyDown={(event) => {
            const next =
              event.key === 'ArrowLeft'
                ? width + 16
                : event.key === 'ArrowRight'
                  ? width - 16
                  : event.key === 'Home'
                    ? 280
                    : event.key === 'End'
                      ? maxWidth
                      : null
            if (next !== null) {
              event.preventDefault()
              event.stopPropagation()
              setWidth(Math.max(280, Math.min(maxWidth, next)))
            }
          }}
        />
      )}
      <div className="inbox-window-spacer" aria-hidden="true" />
      <div className="inbox-rail" hidden={!collapsed}>
        {inboxEnabled && (
          <button
            ref={inboxToggleRef}
            type="button"
            className="inbox-icon-button inbox-rail-toggle"
            onClick={() => openTool('inbox')}
            aria-label={`Open inbox${openCount ? ` (${openCount} open)` : ''}`}
            title="Open inbox (Ctrl+Shift+I)"
            aria-expanded="false"
            aria-controls="personal-inbox-content"
          >
            <InboxIcon />
            {openCount > 0 && <span className="inbox-rail-count">{openCount > 99 ? '99+' : openCount}</span>}
          </button>
        )}
        {notepadEnabled && (
          <button
            ref={notepadToggleRef}
            type="button"
            className="inbox-icon-button inbox-rail-toggle"
            onClick={() => openTool('notepad')}
            aria-label={`Open notepad${noteCount ? ` (${noteCount} ${noteCount === 1 ? 'note' : 'notes'})` : ''}`}
            title="Open notepad (Ctrl+Shift+O)"
            aria-expanded="false"
            aria-controls="personal-notepad-content"
          >
            <NotepadIcon />
            {noteCount > 0 && <span className="inbox-rail-count">{noteCount > 99 ? '99+' : noteCount}</span>}
          </button>
        )}
      </div>
      {!collapsed && effectiveTool === 'inbox' && (
        <InboxPanelContent onCollapse={handleCollapse} switcher={switcher} />
      )}
      {!collapsed && effectiveTool === 'notepad' && (
        <NotepadPanel onCollapse={handleCollapse} switcher={switcher} />
      )}
    </aside>
  )
}
