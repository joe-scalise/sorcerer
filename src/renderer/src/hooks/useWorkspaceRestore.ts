import { useEffect, useState } from 'react'
import { getApi } from '../api/client'
import { getFeatures } from '../features'
import { useAgentStore } from '../stores/useAgentStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useToastStore } from '../stores/useToastStore'
import { useUIStore, findLeaf, getAllSessionIds, getFirstLeaf } from '../stores/useUIStore'
import { restoreSplitLayout } from '../utils/restoreSplitLayout'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function useWorkspaceRestore() {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    const restore = async () => {
      const [sessionsLoaded, agentsLoaded] = await Promise.all([
        useSessionStore.getState().loadSessions(),
        getFeatures().standaloneAgents ? useAgentStore.getState().loadAgents() : true
      ])
      if (cancelled) return
      if (!sessionsLoaded || !agentsLoaded) {
        setStatus('failed')
        return
      }

      // Restore once from the initial inventory. Live status changes while a
      // window is opening must not restart the queue or reset panel selection.
      const { sessions } = useSessionStore.getState()
      const { agents } = useAgentStore.getState()
      const targets = new Set<string>()
      for (const session of sessions) {
        targets.add(session.id)
        targets.add(`quicknotes:session:${session.id}`)
      }
      for (const agent of agents) {
        targets.add(agent.id)
        targets.add(`quicknotes:agent:${agent.id}`)
      }

      const ui = useUIStore.getState()
      const splitRoot = ui.splitRoot ? restoreSplitLayout(ui.splitRoot, (id) => targets.has(id)) : null
      const savedFocus = splitRoot && ui.focusedPanelId ? findLeaf(splitRoot, ui.focusedPanelId) : null
      const maximized = splitRoot && ui.maximizedPanelId ? findLeaf(splitRoot, ui.maximizedPanelId) : null
      // A removed session can take its pane with it. New sessions still need a visible destination.
      const focused = maximized ?? savedFocus ?? (splitRoot && getFirstLeaf(splitRoot))
      const popouts = Array.from(ui.poppedOutSessionIds).filter((id) => !id.startsWith('quicknotes:') && targets.has(id))
      useUIStore.setState({
        splitRoot,
        focusedPanelId: focused?.id ?? null,
        maximizedPanelId: maximized?.id ?? null,
        poppedOutSessionIds: new Set(popouts)
      })

      const { activeSessionId } = useSessionStore.getState()
      if (splitRoot) {
        useSessionStore.setState({ activeSessionId: focused?.sessionId || getAllSessionIds(splitRoot)[0] || null })
      } else if (activeSessionId && !targets.has(activeSessionId)) {
        useSessionStore.setState({ activeSessionId: null })
      }
      setStatus('ready')

      // Opening a BrowserWindow returns before its renderer finishes loading.
      // Stagger those processes while the main workspace is available.
      const initialDelay = window.location.protocol === 'http:' ? 1500 : 0
      for (const [index, panelId] of popouts.entries()) {
        await delay(index === 0 ? initialDelay : 1200)
        if (cancelled) return
        if (!useUIStore.getState().poppedOutSessionIds.has(panelId)) continue
        const entity = useSessionStore.getState().sessions.find((s) => s.id === panelId)
          ?? useAgentStore.getState().agents.find((a) => a.id === panelId)
        if (!entity) {
          useUIStore.getState().removePoppedOut(panelId)
          continue
        }
        try {
          await getApi().popout.open('terminal', panelId, entity.name)
        } catch (error) {
          if (cancelled) return
          console.error('Could not restore saved popout:', error)
          useUIStore.getState().removePoppedOut(panelId)
          useToastStore.getState().addToast('Could not reopen a saved window. Its content is available in the sidebar.', 'error')
        }
      }
    }
    queueMicrotask(() => { if (!cancelled) void restore() })
    return () => { cancelled = true }
  }, [attempt])

  const retry = () => {
    setStatus('loading')
    setAttempt((count) => count + 1)
  }
  return { status, retry }
}
