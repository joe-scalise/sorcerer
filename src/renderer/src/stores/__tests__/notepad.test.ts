// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NotepadNote } from '../../../../shared/notepad'

const notepadApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn()
}))

vi.mock('../../api/client', () => ({
  getApi: () => ({ notepad: notepadApi })
}))

import { resetNotepadPendingState, useNotepadStore } from '../useNotepadStore'
import { useInboxStore } from '../useInboxStore'
import { useRightPanelStore } from '../useRightPanelStore'

function makeNote(overrides: Partial<NotepadNote> = {}): NotepadNote {
  const id = overrides.id ?? 'note-1'
  return {
    id,
    title: 'Initial title',
    content: 'Initial body',
    pinned: false,
    created_at: 1000,
    updated_at: 1000,
    deleted_at: null,
    revision: 1,
    content_hash: '0000000000000001',
    sync_status: 'local',
    remote_id: null,
    last_synced_at: null,
    ...overrides
  }
}

describe('useNotepadStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    resetNotepadPendingState()
    useNotepadStore.setState(useNotepadStore.getInitialState(), true)
    useInboxStore.setState(useInboxStore.getInitialState(), true)
    useRightPanelStore.setState(useRightPanelStore.getInitialState(), true)
  })

  afterEach(() => {
    resetNotepadPendingState()
    vi.useRealTimers()
  })

  it('loads notes sorted by pinned then updated_at and selects the first note', async () => {
    const olderPinned = makeNote({ id: 'pinned', title: 'Pinned', pinned: true, updated_at: 500 })
    const newer = makeNote({ id: 'newer', title: 'Newer', pinned: false, updated_at: 2000 })
    notepadApi.list.mockResolvedValueOnce([newer, olderPinned])

    await useNotepadStore.getState().loadNotes()

    const state = useNotepadStore.getState()
    expect(state.loaded).toBe(true)
    expect(state.notes.map((n) => n.id)).toEqual(['pinned', 'newer'])
    expect(state.selectedNoteId).toBe('pinned')
  })

  it('debounces edits and saves once, preserving newer in-flight edits', async () => {
    vi.useFakeTimers()
    const note = makeNote()
    useNotepadStore.setState({ notes: [note], selectedNoteId: note.id, loaded: true })

    let resolveFirstSave!: (value: NotepadNote) => void
    notepadApi.update.mockImplementationOnce(
      () => new Promise<NotepadNote>((resolve) => { resolveFirstSave = resolve })
    )

    useNotepadStore.getState().updateTitle(note.id, 'Draft 1')
    useNotepadStore.getState().updateContent(note.id, 'Body 1')
    expect(notepadApi.update).not.toHaveBeenCalled()
    expect(useNotepadStore.getState().saveStatus).toBe('saving')

    await vi.advanceTimersByTimeAsync(400)
    expect(notepadApi.update).toHaveBeenCalledTimes(1)
    expect(notepadApi.update).toHaveBeenCalledWith(note.id, { title: 'Draft 1', content: 'Body 1' })

    // User keeps typing while the first save is still in flight.
    useNotepadStore.getState().updateContent(note.id, 'Body 2')

    notepadApi.update.mockImplementationOnce(async (_id, changes) => ({
      ...note,
      title: 'Draft 1',
      ...changes,
      revision: 3
    }))

    resolveFirstSave({ ...note, title: 'Draft 1', content: 'Body 1', revision: 2 })
    await Promise.resolve()
    await Promise.resolve()

    // In-flight response must not clobber 'Body 2'.
    expect(useNotepadStore.getState().notes[0].content).toBe('Body 2')

    const flushed = await useNotepadStore.getState().flush()
    expect(flushed).toBe(true)
    expect(notepadApi.update).toHaveBeenCalledTimes(2)
    expect(notepadApi.update).toHaveBeenLastCalledWith(note.id, { content: 'Body 2' })
    expect(useNotepadStore.getState().saveStatus).toBe('saved')
  })

  it('retains dirty changes on save failure and retries cleanly on flush', async () => {
    const note = makeNote()
    useNotepadStore.setState({ notes: [note], selectedNoteId: note.id, loaded: true })

    useNotepadStore.getState().updateContent(note.id, 'Unsaved work')
    notepadApi.update.mockRejectedValueOnce(new Error('Disk full'))

    const first = await useNotepadStore.getState().flush()
    expect(first).toBe(false)
    expect(useNotepadStore.getState().saveStatus).toBe('error')
    expect(useNotepadStore.getState().saveError).toContain('Disk full')
    expect(useNotepadStore.getState().notes[0].content).toBe('Unsaved work')

    notepadApi.update.mockResolvedValueOnce({ ...note, content: 'Unsaved work', revision: 2 })
    const second = await useNotepadStore.getState().flush()
    expect(second).toBe(true)
    expect(useNotepadStore.getState().saveStatus).toBe('saved')
    expect(useNotepadStore.getState().saveError).toBeNull()
  })

  it('flushes pending edits when switching notes and supports pin revert on error', async () => {
    const first = makeNote({ id: 'one', title: 'One', updated_at: 2000 })
    const second = makeNote({ id: 'two', title: 'Two', updated_at: 1000 })
    useNotepadStore.setState({ notes: [first, second], selectedNoteId: 'one', loaded: true })

    notepadApi.update.mockResolvedValueOnce({ ...first, content: 'Edited one', revision: 2 })
    useNotepadStore.getState().updateContent('one', 'Edited one')
    useNotepadStore.getState().selectNote('two')
    expect(useNotepadStore.getState().selectedNoteId).toBe('two')
    expect(useNotepadStore.getState().listOpen).toBe(false)
    await Promise.resolve()
    expect(notepadApi.update).toHaveBeenCalledWith('one', { content: 'Edited one' })

    // Pin failure reverts pinned flag cleanly.
    notepadApi.update.mockRejectedValueOnce(new Error('Read-only'))
    const ok = await useNotepadStore.getState().togglePin('two')
    expect(ok).toBe(false)
    expect(useNotepadStore.getState().notes.find((n) => n.id === 'two')?.pinned).toBe(false)
  })

  it('coordinates exclusive activeTool and Settings toggles with useInboxStore', () => {
    const rp = useRightPanelStore.getState()
    rp.openTool('notepad')
    expect(useRightPanelStore.getState().activeTool).toBe('notepad')
    expect(useInboxStore.getState().collapsed).toBe(false)

    // Calling openCapture() (Ctrl+Shift+I) must switch back to inbox and expand.
    useRightPanelStore.getState().collapse()
    expect(useInboxStore.getState().collapsed).toBe(true)
    useInboxStore.getState().openCapture()
    expect(useRightPanelStore.getState().activeTool).toBe('inbox')
    expect(useInboxStore.getState().collapsed).toBe(false)

    // Disabling inbox switches activeTool to notepad.
    useRightPanelStore.getState().setInboxEnabled(false)
    expect(useInboxStore.getState().enabled).toBe(false)
    expect(useRightPanelStore.getState().activeTool).toBe('notepad')

    // Re-enabling inbox while notepad is disabled switches back to inbox.
    useRightPanelStore.getState().setNotepadEnabled(false)
    expect(useRightPanelStore.getState().notepadEnabled).toBe(false)
    useRightPanelStore.getState().setInboxEnabled(true)
    expect(useRightPanelStore.getState().activeTool).toBe('inbox')
  })
})
