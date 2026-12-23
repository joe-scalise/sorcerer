import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { useInboxStore } from './useInboxStore'
import { useNotepadStore } from './useNotepadStore'

export type RightPanelTool = 'inbox' | 'notepad'

interface RightPanelState {
  activeTool: RightPanelTool
  notepadEnabled: boolean
  notepadFocusRequest: number
  openTool: (tool: RightPanelTool) => void
  collapse: () => void
  setActiveTool: (tool: RightPanelTool) => void
  setNotepadEnabled: (enabled: boolean) => void
  setInboxEnabled: (enabled: boolean) => void
}

export const useRightPanelStore = create<RightPanelState>()(
  persist(
    (set, get) => ({
      activeTool: 'inbox',
      notepadEnabled: true,
      notepadFocusRequest: 0,

      openTool: (tool) => {
        const inbox = useInboxStore.getState()
        if (tool === 'inbox' && !inbox.enabled) return
        if (tool === 'notepad' && !get().notepadEnabled) return
        if (get().activeTool === 'notepad' && tool !== 'notepad') {
          void useNotepadStore.getState().flush()
        }
        set((state) => ({
          activeTool: tool,
          notepadFocusRequest: tool === 'notepad' ? state.notepadFocusRequest + 1 : state.notepadFocusRequest
        }))
        inbox.setCollapsed(false)
      },

      collapse: () => {
        void useNotepadStore.getState().flush()
        useInboxStore.getState().setCollapsed(true)
      },

      setActiveTool: (tool) => {
        const inbox = useInboxStore.getState()
        if (tool === 'inbox' && !inbox.enabled) return
        if (tool === 'notepad' && !get().notepadEnabled) return
        if (get().activeTool === 'notepad' && tool !== 'notepad') {
          void useNotepadStore.getState().flush()
        }
        set({ activeTool: tool })
      },

      setNotepadEnabled: (enabled) => {
        const inboxEnabled = useInboxStore.getState().enabled
        if (!enabled) {
          void useNotepadStore.getState().flush()
          set((state) => ({
            notepadEnabled: false,
            activeTool: state.activeTool === 'notepad' && inboxEnabled ? 'inbox' : state.activeTool
          }))
          return
        }
        set((state) => ({
          notepadEnabled: true,
          activeTool: !inboxEnabled ? 'notepad' : state.activeTool
        }))
      },

      setInboxEnabled: (enabled) => {
        useInboxStore.getState().setEnabled(enabled)
        set((state) => {
          if (!enabled && state.activeTool === 'inbox' && state.notepadEnabled) {
            return { activeTool: 'notepad' }
          }
          if (enabled && !state.notepadEnabled && state.activeTool !== 'inbox') {
            return { activeTool: 'inbox' }
          }
          return state
        })
      }
    }),
    {
      name: 'sorcerer-right-panel-v1',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        activeTool: state.activeTool,
        notepadEnabled: state.notepadEnabled
      })
    }
  )
)

// Keep right-panel activeTool synchronized when inbox actions (e.g. Ctrl+Shift+I) or Settings toggle useInboxStore directly.
useInboxStore.subscribe((state, prev) => {
  const rightPanel = useRightPanelStore.getState()
  if (state.focusRequest !== prev.focusRequest && state.enabled && rightPanel.activeTool !== 'inbox') {
    useRightPanelStore.setState({ activeTool: 'inbox' })
  }
  if (!state.enabled && prev.enabled && rightPanel.activeTool === 'inbox' && rightPanel.notepadEnabled) {
    useRightPanelStore.setState({ activeTool: 'notepad' })
  }
  if (state.enabled && !prev.enabled && !rightPanel.notepadEnabled && rightPanel.activeTool !== 'inbox') {
    useRightPanelStore.setState({ activeTool: 'inbox' })
  }
})
