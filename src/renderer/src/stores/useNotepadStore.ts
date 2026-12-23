import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { getApi } from '../api/client'
import type { NotepadCreateInput, NotepadNote, NotepadUpdateInput } from '../../../shared/notepad'

export type NotepadEditorMode = 'live' | 'source'
export type NotepadSaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const AUTO_SAVE_DELAY_MS = 400

// Serialize writes and refreshes so an older response cannot undo a newer edit.
let operations: Promise<unknown> = Promise.resolve()
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = operations.then(operation)
  operations = next.catch(() => {})
  return next
}

const pendingChanges = new Map<string, NotepadUpdateInput>()
let debounceTimer: ReturnType<typeof setTimeout> | null = null

function clearDebounceTimer(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? `${fallback} ${error.message}` : fallback
}

function sortNotes(notes: NotepadNote[]): NotepadNote[] {
  return [...notes].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      b.updated_at - a.updated_at ||
      b.created_at - a.created_at ||
      a.id.localeCompare(b.id)
  )
}

function mergePendingIntoNote(note: NotepadNote, pending: NotepadUpdateInput | undefined): NotepadNote {
  if (!pending) return note
  return {
    ...note,
    ...(pending.title !== undefined ? { title: pending.title } : {}),
    ...(pending.content !== undefined ? { content: pending.content } : {}),
    ...(pending.pinned !== undefined ? { pinned: pending.pinned } : {})
  }
}

function mergeServerNote(current: NotepadNote, saved: NotepadNote, newerPending: NotepadUpdateInput | undefined): NotepadNote {
  return {
    ...saved,
    title: newerPending?.title !== undefined ? current.title : saved.title,
    content: newerPending?.content !== undefined ? current.content : saved.content,
    pinned: newerPending?.pinned !== undefined ? current.pinned : saved.pinned
  }
}

function queuePendingChange(id: string, changes: NotepadUpdateInput): void {
  const existing = pendingChanges.get(id) ?? {}
  pendingChanges.set(id, { ...existing, ...changes })
}

export function resetNotepadPendingState(): void {
  clearDebounceTimer()
  pendingChanges.clear()
}

interface NotepadState {
  notes: NotepadNote[]
  selectedNoteId: string | null
  searchQuery: string
  editorMode: NotepadEditorMode
  listOpen: boolean
  loaded: boolean
  loading: boolean
  loadError: string | null
  saveStatus: NotepadSaveStatus
  saveError: string | null
  creating: boolean
  deletingId: string | null
  loadNotes: () => Promise<void>
  createNote: (input?: NotepadCreateInput) => Promise<NotepadNote | null>
  selectNote: (id: string | null) => void
  updateTitle: (id: string, title: string) => void
  updateContent: (id: string, content: string) => void
  togglePin: (id: string) => Promise<boolean>
  deleteNote: (id: string) => Promise<boolean>
  setSearchQuery: (query: string) => void
  setEditorMode: (mode: NotepadEditorMode) => void
  setListOpen: (open: boolean) => void
  flush: (onlyNoteId?: string) => Promise<boolean>
}

export const useNotepadStore = create<NotepadState>()(
  persist(
    (set, get) => {
      const scheduleFlush = () => {
        clearDebounceTimer()
        debounceTimer = setTimeout(() => {
          debounceTimer = null
          void get().flush()
        }, AUTO_SAVE_DELAY_MS)
      }

      return {
        notes: [],
        selectedNoteId: null,
        searchQuery: '',
        editorMode: 'live',
        listOpen: false,
        loaded: false,
        loading: false,
        loadError: null,
        saveStatus: 'idle',
        saveError: null,
        creating: false,
        deletingId: null,

        loadNotes: async () => {
          if (get().loading) return
          set({ loading: true, loadError: null })
          try {
            await enqueue(async () => {
              const fetched = await getApi().notepad.list()
              const merged = sortNotes(
                fetched.map((note) => mergePendingIntoNote(note, pendingChanges.get(note.id)))
              )
              const currentSelected = get().selectedNoteId
              const hasSelected = Boolean(currentSelected && merged.some((n) => n.id === currentSelected))
              set({
                notes: merged,
                selectedNoteId: hasSelected ? currentSelected : (merged[0]?.id ?? null),
                loaded: true
              })
            })
          } catch (error) {
            set({ loadError: errorMessage(error, 'Could not load your notes. Try again.') })
          } finally {
            set({ loading: false })
          }
        },

        createNote: async (input) => {
          if (get().creating) return null
          set({ creating: true, saveError: null })
          try {
            await get().flush()
            let created: NotepadNote | null = null
            await enqueue(async () => {
              created = await getApi().notepad.create(input ?? {})
              const nextNote = created
              set((state) => ({
                notes: sortNotes([nextNote, ...state.notes.filter((n) => n.id !== nextNote.id)]),
                selectedNoteId: nextNote.id,
                listOpen: false,
                saveStatus: 'saved',
                saveError: null
              }))
            })
            return created
          } catch (error) {
            set({
              saveStatus: 'error',
              saveError: errorMessage(error, 'Could not create a note. Try again.')
            })
            return null
          } finally {
            set({ creating: false })
          }
        },

        selectNote: (id) => {
          const prevId = get().selectedNoteId
          if (prevId && prevId !== id && pendingChanges.has(prevId)) {
            void get().flush(prevId)
          }
          set({
            selectedNoteId: id,
            listOpen: id === null
          })
        },

        updateTitle: (id, title) => {
          const now = Date.now()
          set((state) => ({
            notes: state.notes.map((note) =>
              note.id === id ? { ...note, title, updated_at: now } : note
            ),
            saveStatus: 'saving',
            saveError: null
          }))
          queuePendingChange(id, { title })
          scheduleFlush()
        },

        updateContent: (id, content) => {
          const now = Date.now()
          set((state) => ({
            notes: state.notes.map((note) =>
              note.id === id ? { ...note, content, updated_at: now } : note
            ),
            saveStatus: 'saving',
            saveError: null
          }))
          queuePendingChange(id, { content })
          scheduleFlush()
        },

        togglePin: async (id) => {
          const target = get().notes.find((note) => note.id === id)
          if (!target) return false
          const nextPinned = !target.pinned
          const now = Date.now()
          set((state) => ({
            notes: sortNotes(
              state.notes.map((note) =>
                note.id === id ? { ...note, pinned: nextPinned, updated_at: now } : note
              )
            ),
            saveStatus: 'saving',
            saveError: null
          }))
          queuePendingChange(id, { pinned: nextPinned })
          const ok = await get().flush(id)
          if (!ok) {
            // Only revert pin if no newer pin toggle is already queued.
            const pending = pendingChanges.get(id)
            if (pending?.pinned === nextPinned) {
              const { pinned: _dropped, ...rest } = pending
              if (Object.keys(rest).length === 0) pendingChanges.delete(id)
              else pendingChanges.set(id, rest)
            }
            set((state) => ({
              notes: sortNotes(
                state.notes.map((note) =>
                  note.id === id ? { ...note, pinned: target.pinned } : note
                )
              )
            }))
          }
          return ok
        },

        deleteNote: async (id) => {
          if (get().deletingId === id) return false
          pendingChanges.delete(id)
          if (pendingChanges.size === 0) clearDebounceTimer()
          set({ deletingId: id, saveError: null })
          try {
            await enqueue(async () => {
              await getApi().notepad.delete(id)
              set((state) => {
                const remaining = state.notes.filter((note) => note.id !== id)
                const deletedSelected = state.selectedNoteId === id
                return {
                  notes: remaining,
                  selectedNoteId: deletedSelected ? (remaining[0]?.id ?? null) : state.selectedNoteId,
                  listOpen: remaining.length === 0 ? true : state.listOpen
                }
              })
            })
            return true
          } catch (error) {
            set({
              saveStatus: 'error',
              saveError: errorMessage(error, 'Could not delete this note. Try again.')
            })
            return false
          } finally {
            set({ deletingId: null })
          }
        },

        setSearchQuery: (searchQuery) => set({ searchQuery }),
        setEditorMode: (editorMode) => set({ editorMode }),
        setListOpen: (listOpen) => set({ listOpen }),

        flush: async (onlyNoteId) => {
          if (!onlyNoteId) {
            clearDebounceTimer()
          }
          const entries: Array<[string, NotepadUpdateInput]> = []
          if (onlyNoteId) {
            const change = pendingChanges.get(onlyNoteId)
            if (change) {
              entries.push([onlyNoteId, change])
              pendingChanges.delete(onlyNoteId)
            }
            if (pendingChanges.size === 0) clearDebounceTimer()
          } else {
            for (const [id, change] of pendingChanges.entries()) {
              entries.push([id, change])
            }
            pendingChanges.clear()
          }

          if (entries.length === 0) return true

          set({ saveStatus: 'saving', saveError: null })
          let allOk = true

          for (const [id, changes] of entries) {
            if (!get().notes.some((note) => note.id === id)) continue
            try {
              await enqueue(async () => {
                const saved = await getApi().notepad.update(id, changes)
                const newerPending = pendingChanges.get(id)
                set((state) => ({
                  notes: sortNotes(
                    state.notes.map((note) =>
                      note.id === id ? mergeServerNote(note, saved, newerPending) : note
                    )
                  )
                }))
              })
            } catch (error) {
              allOk = false
              // Restore only fields that weren't superseded by a newer local edit.
              const newer = pendingChanges.get(id) ?? {}
              pendingChanges.set(id, { ...changes, ...newer })
              set({
                saveStatus: 'error',
                saveError: errorMessage(error, 'Could not save note.')
              })
            }
          }

          if (allOk && pendingChanges.size === 0) {
            set({ saveStatus: 'saved', saveError: null })
          }
          return allOk
        }
      }
    },
    {
      name: 'sorcerer-notepad-v1',
      storage: createJSONStorage(() => localStorage),
      // Database records live in SQLite. Only view preferences live here.
      partialize: (state) => ({
        selectedNoteId: state.selectedNoteId,
        editorMode: state.editorMode,
        listOpen: state.listOpen
      })
    }
  )
)
