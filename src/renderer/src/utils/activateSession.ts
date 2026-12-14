import { getApi } from '../api/client'
import { focusTerminal } from '../components/TerminalView'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { findLeafBySession, useUIStore } from '../stores/useUIStore'
import { assignPanelToPopoutTarget } from './popoutSelection'

/** Jump to an existing session without duplicating it in an empty split. */
export async function activateSession(id: string): Promise<void> {
  const session = useSessionStore.getState().sessions.find(item => item.id === id)
  const entity = session ?? useAgentStore.getState().agents.find(item => item.id === id)
  if (!entity || session?.status === 'deleted') return
  const ui = useUIStore.getState()
  ui.setSidebarSelection(session ? { type: 'session', id } : null)
  // Opening an existing popout focuses its window, including multi-panel windows.
  if (ui.poppedOutSessionIds.has(id)) {
    try {
      await getApi().popout.open('terminal', id, entity.name)
      return
    } catch { /* Fall back to the main window if the popout has gone away. */ }
  }
  if (await assignPanelToPopoutTarget(id)) return
  const current = useUIStore.getState()
  if (current.focusModeSessionId && current.focusModeSessionId !== id) current.exitFocusMode()
  const existing = current.splitRoot && findLeafBySession(current.splitRoot, id)
  if (existing) {
    current.setFocusedPanel(existing.id)
    if (current.maximizedPanelId && current.maximizedPanelId !== existing.id) {
      current.toggleMaximizePanel(existing.id)
    }
  } else if (current.maximizedPanelId) {
    current.setFocusedPanel(current.maximizedPanelId)
  }
  useSessionStore.getState().setActiveSession(id)
  requestAnimationFrame(() => {
    if (useSessionStore.getState().activeSessionId === id && !useUIStore.getState().activeDialog) focusTerminal(id)
  })
}
