import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NOTEPAD_TITLE_LIMIT, type NotepadNote } from '../../../shared/notepad'
import { getApi } from '../api/client'
import { useNotepadStore } from '../stores/useNotepadStore'
import { useRightPanelStore } from '../stores/useRightPanelStore'
import { useToastStore } from '../stores/useToastStore'
import { NotepadMarkdownEditor } from './NotepadMarkdownEditor'
import {
  CheckIcon,
  ChevronIcon,
  CopyIcon,
  DownloadIcon,
  NotepadIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon
} from './icons'
import '../styles/notepad.css'

function ListLinesIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <circle cx="4" cy="6" r="1" fill="currentColor" />
      <circle cx="4" cy="12" r="1" fill="currentColor" />
      <circle cx="4" cy="18" r="1" fill="currentColor" />
    </svg>
  )
}

function formatRelativeTime(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) return 0
  return trimmed.split(/\s+/).length
}

function notePreviewLine(content: string): string {
  const line = content.split(/\r?\n/).find((entry) => entry.trim().length > 0)
  if (!line) return 'Empty note'
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/[`*_~]/g, '')
    .trim() || 'Empty note'
}

function toMarkdownFilename(note: NotepadNote): string {
  const raw = note.title.trim().toLowerCase()
  const slug = raw
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return `${slug || `note-${note.id.slice(0, 8)}`}.md`
}

function downloadNoteMarkdown(note: NotepadNote): void {
  const blob = new Blob([note.content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = toMarkdownFilename(note)
    document.body.appendChild(link)
    try {
      link.click()
    } finally {
      link.remove()
    }
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
}

function openExternalLink(href: string): void {
  const openExternal = getApi().window?.openExternal
  if (openExternal) {
    void openExternal(href)
  } else {
    window.open(href, '_blank', 'noopener,noreferrer')
  }
}

function noteDisplayTitle(note: NotepadNote): string {
  return note.title.trim() || 'Untitled note'
}

export interface NotepadPanelProps {
  onCollapse: () => void
  switcher?: ReactNode
}

export function NotepadPanel({ onCollapse, switcher }: NotepadPanelProps) {
  const notes = useNotepadStore((s) => s.notes)
  const selectedNoteId = useNotepadStore((s) => s.selectedNoteId)
  const searchQuery = useNotepadStore((s) => s.searchQuery)
  const editorMode = useNotepadStore((s) => s.editorMode)
  const listOpen = useNotepadStore((s) => s.listOpen)
  const loaded = useNotepadStore((s) => s.loaded)
  const loading = useNotepadStore((s) => s.loading)
  const loadError = useNotepadStore((s) => s.loadError)
  const saveStatus = useNotepadStore((s) => s.saveStatus)
  const saveError = useNotepadStore((s) => s.saveError)
  const creating = useNotepadStore((s) => s.creating)
  const deletingId = useNotepadStore((s) => s.deletingId)

  const loadNotes = useNotepadStore((s) => s.loadNotes)
  const createNote = useNotepadStore((s) => s.createNote)
  const selectNote = useNotepadStore((s) => s.selectNote)
  const updateTitle = useNotepadStore((s) => s.updateTitle)
  const updateContent = useNotepadStore((s) => s.updateContent)
  const togglePin = useNotepadStore((s) => s.togglePin)
  const deleteNote = useNotepadStore((s) => s.deleteNote)
  const setSearchQuery = useNotepadStore((s) => s.setSearchQuery)
  const setEditorMode = useNotepadStore((s) => s.setEditorMode)
  const setListOpen = useNotepadStore((s) => s.setListOpen)
  const flush = useNotepadStore((s) => s.flush)

  const notepadFocusRequest = useRightPanelStore((s) => s.notepadFocusRequest)

  const titleInputRef = useRef<HTMLInputElement>(null)
  const handledFocusRequestRef = useRef(0)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [focusEditorNoteId, setFocusEditorNoteId] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const selectedNote = useMemo(
    () => notes.find((note) => note.id === selectedNoteId) ?? null,
    [notes, selectedNoteId]
  )

  const hasSelectedNote = selectedNote !== null
  const showList = listOpen || !selectedNote

  const filteredNotes = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return notes
    return notes.filter(
      (note) =>
        note.title.toLowerCase().includes(query) ||
        note.content.toLowerCase().includes(query)
    )
  }, [notes, searchQuery])

  const wordCount = selectedNote ? countWords(selectedNote.content) : 0

  // Flush pending edits on visibility change, beforeunload, and unmount.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) void useNotepadStore.getState().flush()
    }
    const onBeforeUnload = () => {
      void useNotepadStore.getState().flush()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('beforeunload', onBeforeUnload)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      void useNotepadStore.getState().flush()
    }
  }, [])

  // Focus title input once per openTool('notepad') / Ctrl+Shift+O request.
  useEffect(() => {
    if (notepadFocusRequest <= handledFocusRequestRef.current) return
    if (listOpen || (loaded && !hasSelectedNote)) {
      handledFocusRequestRef.current = notepadFocusRequest
      return
    }
    if (!hasSelectedNote) return
    handledFocusRequestRef.current = notepadFocusRequest
    titleInputRef.current?.focus()
  }, [notepadFocusRequest, selectedNoteId, hasSelectedNote, listOpen, loaded])

  // Clear inline delete confirmation when switching or deleting notes.
  useEffect(() => {
    if (confirmDeleteId && !notes.some((note) => note.id === confirmDeleteId)) {
      setConfirmDeleteId(null)
    }
  }, [notes, confirmDeleteId])

  const handleCreateNote = async () => {
    const created = await createNote()
    if (created) {
      setConfirmDeleteId(null)
      setFocusEditorNoteId(null)
      requestAnimationFrame(() => titleInputRef.current?.focus())
    }
  }

  const handleCopyMarkdown = async () => {
    if (!selectedNote) return
    try {
      await navigator.clipboard.writeText(selectedNote.content)
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      useToastStore.getState().addToast('Could not copy Markdown to clipboard.', 'error')
    }
  }

  const handleExportMarkdown = () => {
    if (!selectedNote) return
    try {
      downloadNoteMarkdown(selectedNote)
    } catch {
      useToastStore.getState().addToast('Could not export the note. Please try again.', 'error')
    }
  }

  const handleConfirmDelete = async (id: string) => {
    const deleted = await deleteNote(id)
    if (deleted) {
      setConfirmDeleteId(null)
    }
  }

  const handleCollapse = () => {
    void flush()
    onCollapse()
  }

  return (
    <div id="personal-notepad-content" className="notepad-content">
      <header className="inbox-header notepad-header">
        <div className="notepad-header-left">
          {switcher ?? (
            <>
              <NotepadIcon />
              <h2>Notepad</h2>
              <span className="inbox-count" aria-label={`${notes.length} notes`}>
                {notes.length}
              </span>
            </>
          )}
        </div>
        <div className="inbox-header-actions">
          <button
            className={`notepad-list-trigger${showList ? ' is-active' : ''}`}
            type="button"
            aria-label={`Toggle notes list (${notes.length})`}
            title={showList ? 'Hide notes list' : 'Browse notes'}
            aria-expanded={showList}
            disabled={!selectedNote && showList}
            onClick={() => {
              if (!listOpen) setFocusEditorNoteId(null)
              setListOpen(!listOpen)
            }}
          >
            <ListLinesIcon />
            <span>{notes.length}</span>
          </button>
          <button
            className="inbox-icon-button"
            type="button"
            aria-label="New note"
            title="New note"
            disabled={creating}
            onClick={() => {
              void handleCreateNote()
            }}
          >
            <PlusIcon />
          </button>
          <button
            className="inbox-icon-button"
            type="button"
            aria-label="Collapse notepad"
            title="Collapse notepad"
            aria-expanded="true"
            aria-controls="personal-notepad-content"
            onClick={handleCollapse}
          >
            <ChevronIcon />
          </button>
        </div>
      </header>

      <div className="notepad-toolbar">
        <div className="notepad-mode-toggle" role="group" aria-label="Editor mode">
          <button
            type="button"
            className={editorMode === 'live' ? 'is-selected' : ''}
            aria-pressed={editorMode === 'live'}
            onClick={() => setEditorMode('live')}
          >
            Live
          </button>
          <button
            type="button"
            className={editorMode === 'source' ? 'is-selected' : ''}
            aria-pressed={editorMode === 'source'}
            onClick={() => setEditorMode('source')}
          >
            Source
          </button>
        </div>
        <div className="notepad-toolbar-actions">
          <button
            className={`inbox-icon-button${copied ? ' is-active' : ''}`}
            type="button"
            aria-label={copied ? 'Markdown copied' : 'Copy markdown'}
            title={copied ? 'Copied' : 'Copy Markdown'}
            disabled={!selectedNote}
            onClick={() => {
              void handleCopyMarkdown()
            }}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </button>
          <button
            className="inbox-icon-button"
            type="button"
            aria-label="Export markdown"
            title="Export as .md"
            disabled={!selectedNote}
            onClick={handleExportMarkdown}
          >
            <DownloadIcon />
          </button>
        </div>
      </div>

      {loadError && (
        <div className="inbox-load-error" role="alert">
          <p>{loadError}</p>
          <button
            className="inbox-text-button"
            type="button"
            disabled={loading}
            onClick={() => {
              void loadNotes()
            }}
          >
            Try again
          </button>
        </div>
      )}

      {showList ? (
        <div className="notepad-list-drawer" aria-busy={loading && !loaded}>
          {notes.length > 0 && (
            <div className="notepad-search-row">
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <SearchIcon
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 8,
                    width: 13,
                    height: 13,
                    color: 'var(--text-secondary)',
                    pointerEvents: 'none'
                  }}
                />
                <input
                  className="notepad-search-input"
                  style={{ paddingLeft: 26 }}
                  type="search"
                  aria-label="Search notes"
                  placeholder="Search notes…"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                />
              </div>
            </div>
          )}

          <div className="notepad-list">
            {!loaded && loading ? (
              <p className="inbox-loading" role="status">
                Loading your notes…
              </p>
            ) : filteredNotes.length > 0 ? (
              filteredNotes.map((note) => {
                const displayTitle = noteDisplayTitle(note)
                const isUntitled = !note.title.trim()
                const isSelected = note.id === selectedNoteId
                const isConfirming = confirmDeleteId === note.id
                const isDeleting = deletingId === note.id
                return (
                  <article
                    key={note.id}
                    className={`notepad-note-item${isSelected ? ' is-selected' : ''}`}
                    aria-label={displayTitle}
                  >
                    <button
                      type="button"
                      className="notepad-note-item-select"
                      onClick={() => {
                        setConfirmDeleteId(null)
                        setFocusEditorNoteId(note.id)
                        selectNote(note.id)
                      }}
                    >
                      <span className="notepad-note-item-title-row">
                        <span className={`notepad-note-item-title${isUntitled ? ' is-untitled' : ''}`}>
                          {displayTitle}
                        </span>
                        <time
                          className="notepad-note-item-time"
                          dateTime={new Date(note.updated_at).toISOString()}
                          title={new Date(note.updated_at).toLocaleString()}
                        >
                          {formatRelativeTime(note.updated_at)}
                        </time>
                      </span>
                      <span className="notepad-note-item-preview">
                        {notePreviewLine(note.content)}
                      </span>
                    </button>
                    <div className="notepad-note-item-actions">
                      <button
                        className={`inbox-icon-button${note.pinned ? ' is-active' : ''}`}
                        type="button"
                        aria-label={`${note.pinned ? 'Unpin' : 'Pin'}: ${displayTitle}`}
                        title={note.pinned ? 'Unpin' : 'Pin'}
                        aria-pressed={note.pinned}
                        disabled={isDeleting}
                        onClick={() => {
                          void togglePin(note.id)
                        }}
                      >
                        <PinIcon />
                      </button>
                      <button
                        className="inbox-icon-button inbox-delete-button"
                        type="button"
                        aria-label={`Delete: ${displayTitle}`}
                        title="Delete"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(note.id)}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                    {isConfirming && (
                      <div className="inbox-delete-confirm" role="group" aria-label={`Delete ${displayTitle}`}>
                        <span>Delete permanently?</span>
                        <button
                          className="inbox-text-button"
                          type="button"
                          disabled={isDeleting}
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          className="inbox-text-button inbox-delete-confirm-button"
                          type="button"
                          disabled={isDeleting}
                          onClick={() => {
                            void handleConfirmDelete(note.id)
                          }}
                        >
                          {isDeleting ? 'Deleting…' : 'Delete'}
                        </button>
                      </div>
                    )}
                  </article>
                )
              })
            ) : !loadError ? (
              <div className="notepad-empty">
                <NotepadIcon />
                <h3>{searchQuery.trim() ? 'No matching notes.' : 'No notes yet.'}</h3>
                <p>
                  {searchQuery.trim()
                    ? 'Try a different search or clear your filter.'
                    : 'Jot down standalone Markdown notes, checklists, or specs.'}
                </p>
                {!searchQuery.trim() && (
                  <button
                    className="inbox-primary-button"
                    type="button"
                    disabled={creating}
                    onClick={() => {
                      void handleCreateNote()
                    }}
                  >
                    <PlusIcon />
                    {creating ? 'Creating…' : 'New note'}
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : selectedNote ? (
        <div className="notepad-editor-pane">
          <div className="notepad-title-row">
            <input
              ref={titleInputRef}
              className="notepad-title-input"
              type="text"
              aria-label="Note title"
              placeholder="Untitled note"
              value={selectedNote.title}
              maxLength={NOTEPAD_TITLE_LIMIT}
              onChange={(event) => updateTitle(selectedNote.id, event.target.value)}
              onBlur={() => {
                void flush(selectedNote.id)
              }}
            />
            <div className="notepad-title-actions">
              <button
                className={`inbox-icon-button${selectedNote.pinned ? ' is-active' : ''}`}
                type="button"
                aria-label={selectedNote.pinned ? 'Unpin current note' : 'Pin current note'}
                title={selectedNote.pinned ? 'Unpin note' : 'Pin note'}
                aria-pressed={selectedNote.pinned}
                onClick={() => {
                  void togglePin(selectedNote.id)
                }}
              >
                <PinIcon />
              </button>
              <button
                className="inbox-icon-button inbox-delete-button"
                type="button"
                aria-label="Delete current note"
                title="Delete note"
                disabled={deletingId === selectedNote.id}
                onClick={() => setConfirmDeleteId(selectedNote.id)}
              >
                <TrashIcon />
              </button>
            </div>
          </div>
          {confirmDeleteId === selectedNote.id && (
            <div className="notepad-inline-confirm">
              <div
                className="inbox-delete-confirm"
                role="group"
                aria-label={`Delete ${noteDisplayTitle(selectedNote)}`}
              >
                <span>Delete permanently?</span>
                <button
                  className="inbox-text-button"
                  type="button"
                  disabled={deletingId === selectedNote.id}
                  onClick={() => setConfirmDeleteId(null)}
                >
                  Cancel
                </button>
                <button
                  className="inbox-text-button inbox-delete-confirm-button"
                  type="button"
                  disabled={deletingId === selectedNote.id}
                  onClick={() => {
                    void handleConfirmDelete(selectedNote.id)
                  }}
                >
                  {deletingId === selectedNote.id ? 'Deleting…' : 'Delete'}
                </button>
              </div>
            </div>
          )}
          <div className="notepad-editor-body">
            <NotepadMarkdownEditor
              key={selectedNote.id}
              value={selectedNote.content}
              onChange={(next) => updateContent(selectedNote.id, next)}
              onBlur={() => {
                void flush(selectedNote.id)
              }}
              mode={editorMode}
              autoFocus={focusEditorNoteId === selectedNote.id}
              placeholder="Write Markdown… headings, lists, code, checkboxes."
              ariaLabel="Note content"
              onOpenLink={openExternalLink}
            />
          </div>
        </div>
      ) : null}

      <footer className="notepad-footer">
        <div
          className={`notepad-footer-status${saveStatus === 'error' ? ' notepad-footer-status--error' : ''}`}
          role={saveStatus === 'error' ? 'alert' : 'status'}
        >
          {saveStatus === 'saving' ? (
            <span>Saving…</span>
          ) : saveStatus === 'error' ? (
            <>
              <span title={saveError ?? 'Save failed'}>{saveError ?? 'Save failed'}</span>
              <button
                type="button"
                className="notepad-footer-retry"
                onClick={() => {
                  void flush()
                }}
              >
                Retry
              </button>
            </>
          ) : (
            <span>Saved</span>
          )}
        </div>
        <div className="notepad-footer-meta">
          {selectedNote && <span>{wordCount === 1 ? '1 word' : `${wordCount} words`}</span>}
          <span
            className="notepad-local-badge"
            title="Stored locally. Cloud sync coming soon."
          >
            Local only
          </span>
        </div>
      </footer>
    </div>
  )
}
