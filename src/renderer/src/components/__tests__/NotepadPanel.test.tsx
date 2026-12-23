// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem } from '../../../../shared/inbox'
import type { NotepadNote } from '../../../../shared/notepad'

const inboxApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  reorder: vi.fn(),
  delete: vi.fn()
}))

const notepadApi = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn()
}))

const openExternal = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('../../api/client', () => ({
  get isElectron() { return true },
  getApi: () => ({
    inbox: inboxApi,
    notepad: notepadApi,
    window: { openExternal },
    settings: { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined) },
    system: { userInfo: vi.fn(async () => ({ username: 'alice' })), accountPicture: vi.fn(async () => null) }
  })
}))
vi.mock('../Updates', () => ({ UpdateActions: () => null, UpdateSummary: () => null }))
vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn(), focusTerminal: vi.fn() }))

import { RightCompanionPanel } from '../RightCompanionPanel'
import { SettingsDialog } from '../dialogs/SettingsDialog'
import { useInboxStore } from '../../stores/useInboxStore'
import { resetNotepadPendingState, useNotepadStore } from '../../stores/useNotepadStore'
import { useRightPanelStore } from '../../stores/useRightPanelStore'
import { useUIStore } from '../../stores/useUIStore'

let host: HTMLDivElement
let root: Root
let inboxRecords: InboxItem[]
let noteRecords: NotepadNote[]

const sampleInbox: InboxItem = {
  id: 'inbox-1',
  title: 'Review release checklist',
  body: '',
  project_id: null,
  pinned: false,
  status: 'open',
  created_at: 1000,
  updated_at: 1000
}

function makeNote(overrides: Partial<NotepadNote> = {}): NotepadNote {
  const id = overrides.id ?? `note-${noteRecords.length + 1}`
  return {
    id,
    title: 'Project spec',
    content: '# Spec\n\n- [ ] Ship notepad',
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

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  vi.stubGlobal('__APP_VERSION__', 'test')
  localStorage.clear()
  resetNotepadPendingState()

  inboxRecords = [sampleInbox]
  noteRecords = [makeNote({ id: 'n1', title: 'Alpha note', content: '# Alpha\n\n- [ ] First task\n\n[Docs](https://example.com)', updated_at: 2000 })]

  useInboxStore.setState(useInboxStore.getInitialState(), true)
  useNotepadStore.setState(useNotepadStore.getInitialState(), true)
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)

  inboxApi.list.mockImplementation(async () => [...inboxRecords])
  notepadApi.list.mockImplementation(async () => [...noteRecords])
  notepadApi.create.mockImplementation(async (input = {}) => {
    const created = makeNote({
      id: `n-${noteRecords.length + 1}`,
      title: input.title ?? '',
      content: input.content ?? '',
      pinned: input.pinned ?? false,
      created_at: Date.now(),
      updated_at: Date.now()
    })
    noteRecords.unshift(created)
    return created
  })
  notepadApi.update.mockImplementation(async (id, changes) => {
    const idx = noteRecords.findIndex((n) => n.id === id)
    if (idx === -1) throw new Error('Note not found')
    const updated = { ...noteRecords[idx], ...changes, updated_at: Date.now(), revision: noteRecords[idx].revision + 1 }
    noteRecords[idx] = updated
    return updated
  })
  notepadApi.delete.mockImplementation(async (id) => {
    noteRecords = noteRecords.filter((n) => n.id !== id)
  })

  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  resetNotepadPendingState()
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function renderPanel() {
  await act(async () => root.render(<RightCompanionPanel />))
}

function findButton(matcher: (btn: HTMLButtonElement) => boolean, label: string): HTMLButtonElement {
  const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(matcher)
  expect(button, label).toBeDefined()
  return button!
}

async function clickLabel(label: string) {
  const btn = findButton(
    (entry) => entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label,
    label
  )
  await act(async () => btn.click())
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('RightCompanionPanel and NotepadPanel', () => {
  it('shows both independent rail icons when collapsed and switches exclusively between Inbox and Notepad', async () => {
    useInboxStore.setState({ collapsed: true })
    await renderPanel()

    const inboxRailBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Open inbox (1 open)"]')
    const notepadRailBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Open notepad (1 note)"]')
    expect(inboxRailBtn).toBeTruthy()
    expect(notepadRailBtn).toBeTruthy()

    // Clicking Notepad opens Notepad ONLY (Inbox content is not rendered).
    await act(async () => notepadRailBtn!.click())
    expect(host.querySelector('#personal-notepad-content')).toBeTruthy()
    expect(host.querySelector('#personal-inbox-content')).toBeNull()

    // Header switcher flips exclusively back to Inbox.
    await clickLabel('Inbox (1 open)')
    expect(host.querySelector('#personal-inbox-content')).toBeTruthy()
    expect(host.querySelector('#personal-notepad-content')).toBeNull()

    // Switching back to Notepad via header switcher.
    await clickLabel('Notepad (1 note)')
    expect(host.querySelector('#personal-notepad-content')).toBeTruthy()
    expect(host.querySelector('#personal-inbox-content')).toBeNull()
  })

  it('creates, edits, toggles Live/Source mode, pins, searches, and confirms delete on notes', async () => {
    useRightPanelStore.setState({ activeTool: 'notepad' })
    noteRecords = [
      makeNote({ id: 'n1', title: 'Alpha note', content: '# Alpha\n\n- [ ] Task one', updated_at: 2000 }),
      makeNote({ id: 'n2', title: '', content: 'Untitled body with needle', updated_at: 1000 })
    ]
    await renderPanel()

    // Title editor shows selected note and Live mode renders heading + checkbox.
    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
    expect(titleInput.value).toBe('Alpha note')
    expect(host.querySelector('.notepad-md-preview h1')?.textContent).toBe('Alpha')
    expect(host.querySelector('.notepad-md-preview input[type="checkbox"]')).toBeTruthy()
    expect(host.textContent).toContain('Local only')

    // Switch to Source mode and back to Live.
    await clickLabel('Source')
    expect(host.querySelector('textarea.notepad-md-source')).toBeTruthy()
    await clickLabel('Live')
    expect(host.querySelector('.notepad-md-live')).toBeTruthy()

    // Edit title and blur flushes save immediately.
    act(() => titleInput.focus())
    setInputValue(titleInput, 'Alpha renamed')
    await act(async () => {
      titleInput.blur()
      await Promise.resolve()
    })
    expect(notepadApi.update).toHaveBeenCalledWith('n1', { title: 'Alpha renamed' })

    // Open list drawer, verify untitled fallback, search, pin, and inline delete confirm.
    await clickLabel('Toggle notes list (2)')
    expect(host.textContent).toContain('Untitled note')

    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search notes"]')!
    setInputValue(search, 'needle')
    expect(host.querySelectorAll('article.notepad-note-item')).toHaveLength(1)
    expect(host.textContent).toContain('Untitled note')

    await clickLabel('Pin: Untitled note')
    expect(notepadApi.update).toHaveBeenCalledWith('n2', { pinned: true })

    await clickLabel('Delete: Untitled note')
    await clickLabel('Cancel')
    expect(notepadApi.delete).not.toHaveBeenCalled()

    await clickLabel('Delete: Untitled note')
    await clickLabel('Delete')
    expect(notepadApi.delete).toHaveBeenCalledWith('n2')

    // Create a new note.
    await clickLabel('New note')
    expect(notepadApi.create).toHaveBeenCalledWith({})
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')?.value).toBe('')
  })

  it('opens safe external markdown links via preload openExternal', async () => {
    useRightPanelStore.setState({ activeTool: 'notepad' })
    await renderPanel()

    const link = host.querySelector<HTMLAnchorElement>('.notepad-md-preview a')!
    expect(link).toBeTruthy()
    await act(async () => link.click())
    expect(openExternal).toHaveBeenCalledWith('https://example.com')
  })

  it('hides the right panel only when both Inbox and Notepad are disabled via Settings', async () => {
    useUIStore.getState().openDialog('settings')
    await act(async () =>
      root.render(
        <>
          <RightCompanionPanel />
          <SettingsDialog />
        </>
      )
    )

    const inboxToggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show inbox"]')!
    const notepadToggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show notepad"]')!
    expect(inboxToggle.getAttribute('aria-checked')).toBe('true')
    expect(notepadToggle.getAttribute('aria-checked')).toBe('true')

    // Disable Inbox -> panel stays mounted and switches to Notepad; switcher disappears.
    await act(async () => inboxToggle.click())
    expect(host.querySelector('[data-right-panel]')).toBeTruthy()
    expect(host.querySelector('#personal-notepad-content')).toBeTruthy()
    expect(host.querySelector('.right-panel-switcher')).toBeNull()

    // Disable Notepad too -> entire right panel disappears.
    await act(async () => notepadToggle.click())
    expect(host.querySelector('[data-right-panel]')).toBeNull()

    // Re-enable Notepad -> panel returns showing Notepad.
    await act(async () => notepadToggle.click())
    expect(host.querySelector('#personal-notepad-content')).toBeTruthy()
  })

  it('keeps focus in the body editor while typing sequentially in Live and Source modes after openTool("notepad")', async () => {
    noteRecords = [
      makeNote({ id: 'n1', title: 'Focus test', content: 'Start', updated_at: 2000 })
    ]
    await act(async () => useRightPanelStore.getState().openTool('notepad'))
    expect(useRightPanelStore.getState().notepadFocusRequest).toBeGreaterThan(0)
    await renderPanel()

    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
    expect(titleInput).toBeTruthy()
    // Initial focus request lands on the title input once.
    expect(document.activeElement).toBe(titleInput)

    // Live mode: activate block, type multiple characters sequentially.
    const liveBlock = host.querySelector<HTMLElement>('.notepad-md-block--preview')!
    await act(async () => liveBlock.click())
    const liveTextarea = host.querySelector<HTMLTextAreaElement>('textarea.notepad-md-textarea')!
    expect(document.activeElement).toBe(liveTextarea)

    for (const ch of ' hello!') {
      setInputValue(liveTextarea, liveTextarea.value + ch)
      expect(document.activeElement).toBe(liveTextarea)
      expect(document.activeElement).not.toBe(titleInput)
    }
    expect(liveTextarea.value).toBe('Start hello!')
    expect(useNotepadStore.getState().notes[0].content).toBe('Start hello!')

    // Switch to Source mode: should NOT jump focus back to the title input.
    await clickLabel('Source')
    expect(document.activeElement).not.toBe(titleInput)
    const sourceTextarea = host.querySelector<HTMLTextAreaElement>('textarea.notepad-md-source')!
    act(() => sourceTextarea.focus())
    expect(document.activeElement).toBe(sourceTextarea)

    for (const ch of ' world?') {
      setInputValue(sourceTextarea, sourceTextarea.value + ch)
      expect(document.activeElement).toBe(sourceTextarea)
      expect(document.activeElement).not.toBe(titleInput)
    }
    expect(sourceTextarea.value).toBe('Start hello! world?')
    expect(useNotepadStore.getState().notes[0].content).toBe('Start hello! world?')

    // Switching back to Live mode and toggling the notes list must not steal focus back to title.
    await clickLabel('Live')
    expect(document.activeElement).not.toBe(titleInput)
    await clickLabel('Toggle notes list (1)')
    await clickLabel('Toggle notes list (1)')
    expect(document.activeElement).not.toBe(host.querySelector<HTMLInputElement>('input[aria-label="Note title"]'))
  })

  it('keeps focus in the Note title input while typing after picking a note from the list', async () => {
    noteRecords = [
      makeNote({ id: 'n1', title: 'First note', content: 'Body one', updated_at: 2000 }),
      makeNote({ id: 'n2', title: 'Second note', content: 'Body two', updated_at: 1000 })
    ]
    await act(async () => useRightPanelStore.getState().openTool('notepad'))
    await renderPanel()

    // Open list and pick the second note (sets focusEditorNoteId='n2').
    await clickLabel('Toggle notes list (2)')
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('button.notepad-note-item-select')[1].click()
    })

    // Picking a note focuses its body editor once, and does NOT get stolen by the consumed notepadFocusRequest.
    const editorTextarea = host.querySelector<HTMLTextAreaElement>('textarea.notepad-md-textarea')!
    expect(document.activeElement).toBe(editorTextarea)

    // Move focus to the Note title input and type multiple characters.
    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
    act(() => titleInput.focus())
    expect(document.activeElement).toBe(titleInput)

    for (const ch of ' updated') {
      setInputValue(titleInput, titleInput.value + ch)
      expect(document.activeElement).toBe(titleInput)
    }
    expect(titleInput.value).toBe('Second note updated')
    expect(useNotepadStore.getState().notes.find((n) => n.id === 'n2')?.title).toBe('Second note updated')
  })

  it('does not steal focus to title when picking a note after openTool("notepad") ran with list open', async () => {
    noteRecords = [
      makeNote({ id: 'n1', title: 'Alpha', content: 'Body A', updated_at: 2000 }),
      makeNote({ id: 'n2', title: 'Beta', content: 'Body B', updated_at: 1000 })
    ]
    useNotepadStore.setState({ listOpen: true })
    await act(async () => useRightPanelStore.getState().openTool('notepad'))
    await renderPanel()

    // Pick Beta from the open list -> focus should land in Beta's editor, NOT title.
    await act(async () => {
      host.querySelectorAll<HTMLButtonElement>('button.notepad-note-item-select')[1].click()
    })
    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="Note title"]')!
    const editorTextarea = host.querySelector<HTMLTextAreaElement>('textarea.notepad-md-textarea')!
    expect(document.activeElement).toBe(editorTextarea)
    expect(document.activeElement).not.toBe(titleInput)

    // Typing sequentially stays in editor.
    for (const ch of ' xyz') {
      setInputValue(editorTextarea, editorTextarea.value + ch)
      expect(document.activeElement).toBe(editorTextarea)
    }
    expect(editorTextarea.value).toBe('Body B xyz')
  })
})
