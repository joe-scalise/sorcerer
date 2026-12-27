import { useEffect, useRef, useCallback, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { getApi } from '../api/client'
import { observeTerminalSize } from '../utils/terminalSizing'
import { handleShiftEnterKeyEvent, supportsMultilineShiftEnter } from '../utils/terminalKeyboard'
import {
  createTerminalLinkHandler,
  createTerminalLinkTooltip,
  createWebLinkProvider
} from '../utils/terminalLinks'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { useUIStore } from '../stores/useUIStore'
import { getAppliedTheme, toXtermTheme, type SorcererTheme } from '../themes'
import '@xterm/xterm/css/xterm.css'

interface TerminalViewProps {
  sessionId: string
  pid?: number | null
  isFocused?: boolean
  isFocusOverlay?: boolean
}

// Cache terminal instances so they survive React re-renders
interface CachedTerminal {
  terminal: Terminal
  fitAddon: FitAddon
  pid?: number | null
  attached: boolean
  sizing?: ReturnType<typeof observeTerminalSize>
  _ipcCleanup?: () => void
}
const terminalCache = new Map<string, CachedTerminal>()

// Module-level font size — loaded lazily on first terminal mount, kept in sync via custom event
let terminalFontSize: number | undefined
let fontSizeLoaded = false
function ensureFontSizeLoaded() {
  if (fontSizeLoaded || terminalFontSize !== undefined) return
  fontSizeLoaded = true
  getApi().settings.get('terminalFontSize').then((v: string | undefined) => {
    // A settings change made while the initial read was in flight wins.
    if (terminalFontSize === undefined && v) applyFontSize(Number(v))
  })
}

function applyFontSize(size: number) {
  if (!Number.isFinite(size) || size <= 0 || size === terminalFontSize) return
  terminalFontSize = size
  for (const cached of terminalCache.values()) {
    cached.terminal.options.fontSize = size
    cached.sizing?.fit()
  }
}

window.addEventListener('sorcerer:fontSizeChange', (e: Event) => {
  applyFontSize((e as CustomEvent<number>).detail)
})

// Live theme updates — mirrors the fontSizeChange listener above
window.addEventListener('sorcerer:themeChange', (e: Event) => {
  const theme = (e as CustomEvent<SorcererTheme>).detail
  if (!theme) return
  for (const [, cached] of terminalCache) {
    cached.terminal.options.theme = toXtermTheme(theme)
  }
})

/** Focus a terminal by session ID (used by keyboard shortcuts) */
export function focusTerminal(sessionId: string): void {
  const cached = terminalCache.get(sessionId)
  if (cached) cached.terminal.focus()
}

export function TerminalView(props: TerminalViewProps) {
  // A cached xterm has one DOM owner. Unmount only the covered attachment
  // so closing Focus Mode reattaches the live terminal to its original pane.
  const covered = useUIStore(state => state.focusModeSessionId === props.sessionId)
  if (covered && !props.isFocusOverlay) return null
  return <AttachedTerminal {...props} />
}

function AttachedTerminal({ sessionId, pid, isFocused }: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const attach = useCallback(() => {
    if (!containerRef.current) return
    ensureFontSizeLoaded()

    let cached = terminalCache.get(sessionId)
    // A restart can replace a running PTY without unmounting this panel.
    if (cached && pid != null && cached.pid != null && pid !== cached.pid) {
      disposeTerminal(sessionId)
      cached = undefined
    }
    if (!cached) {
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
        fontSize: terminalFontSize ?? 13,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Consolas', monospace",
        drawBoldTextInBrightColors: false,
        theme: toXtermTheme(theme),
        allowTransparency: false,
        scrollback: 5000,
        lineHeight: 1.2,
        linkHandler
      })
      terminalRef = terminal
      const linkProviderDisposable = terminal.registerLinkProvider?.(createWebLinkProvider(terminal, linkHandler))

      const fitAddon = new FitAddon()
      terminal.loadAddon(fitAddon)

      cached = { terminal, fitAddon, pid, attached: false }
      terminalCache.set(sessionId, cached)

      // Intercept Ctrl+I before xterm processes it (Ctrl+I = Tab in terminal)
      // Also handle Ctrl+V paste explicitly — xterm's built-in paste can fail
      // in Electron when switching between split panels
      terminal.attachCustomKeyEventHandler((e: KeyboardEvent) => {
        // This is a workspace shortcut only when the main window has an inbox.
        if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === 'i' && e.type === 'keydown' && document.querySelector('[data-inbox]')) {
          return false
        }
        if (e.ctrlKey && e.key === 'i' && e.type === 'keydown') {
          e.preventDefault()
          window.dispatchEvent(new CustomEvent('sorcerer:dictation', { detail: sessionId }))
          return false
        }
        if (e.ctrlKey && e.key === 'v' && e.type === 'keydown') {
          e.preventDefault()
          navigator.clipboard.readText().then((text) => {
            if (text) terminal.paste(text)
          }).catch(() => {})
          return false
        }
        // Let Ctrl+B bubble up to the window handler for sidebar toggle
        if (e.ctrlKey && e.key === 'b' && e.type === 'keydown') {
          return false
        }
        // Reserve only Ctrl+Alt+Up/Down for Sorcerer. Alt+Up/Down and
        // Shift+Left/Right belong to terminal apps (including Codex questions).
        if (e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey &&
            (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.type === 'keydown') {
          return false
        }
        const shiftEnter = handleShiftEnterKeyEvent(e, {
          enabled: supportsMultilineShiftEnter(
            useSessionStore.getState().sessions.find((s) => s.id === sessionId)?.type
          ),
          write: (data) => getApi().terminal.write(sessionId, data)
        })
        if (shiftEnter !== null) return shiftEnter
        return true
      })

      // Copy selection to clipboard on select
      terminal.onSelectionChange(() => {
        const selection = terminal.getSelection()
        if (selection) {
          navigator.clipboard.writeText(selection).catch(() => {})
        }
      })

      // Forward keyboard input to PTY
      terminal.onData((data) => {
        getApi().terminal.write(sessionId, data)
      })

      // Listen for PTY output
      const unsubData = getApi().terminal.onData(sessionId, (data: string) => {
        terminal.write(data)
      })

      const unsubExit = getApi().terminal.onExit(sessionId, (exitCode: number) => {
        if (useSessionStore.getState().sessions.some((s) => s.id === sessionId)) {
          // The store replaces this run with the idle panel and disposes its
          // terminal, even when the user is currently viewing another session.
          useSessionStore.getState().updateSessionInStore(sessionId, {
            status: 'idle', pid: null, last_exit_code: exitCode, last_exited_at: Math.floor(Date.now() / 1000)
          })
          return
        }
        // Check if this is a scheduled agent — if so, don't show exit overlay
        const agent = useAgentStore.getState().agents.find((a) => a.id === sessionId)
        if (agent?.mission && agent?.schedule_minutes > 0) {
          const mins = agent.schedule_minutes
          const label = mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h` : 'tomorrow'
          terminal.writeln(`\r\n\x1b[90m[Mission complete (exit ${exitCode}) — next run in ~${label}]\x1b[0m`)
          useAgentStore.getState().updateAgentInStore(sessionId, { status: 'idle', pid: null })
          // Don't set exited=true — terminal stays open, orchestrator will respawn
          return
        }
        useAgentStore.getState().updateAgentInStore(sessionId, { status: 'idle', pid: null })
      })

      cached._ipcCleanup = () => {
        linkProviderDisposable?.dispose()
        tooltip.dispose()
        unsubData()
        unsubExit()
      }
    }

    if (pid != null) cached.pid = pid
    const { terminal, fitAddon } = cached

    if (!cached.attached) {
      containerRef.current.innerHTML = ''
      terminal.open(containerRef.current)
      cached.attached = true
    } else {
      const xtermElement = terminal.element
      if (xtermElement && xtermElement.parentElement !== containerRef.current) {
        containerRef.current.innerHTML = ''
        containerRef.current.appendChild(xtermElement)
      }
    }

    const entry = cached
    entry.sizing?.dispose()
    const sizing = observeTerminalSize(containerRef.current, terminal, fitAddon, (cols, rows) => {
      getApi().terminal.resize(sessionId, cols, rows)
    })
    entry.sizing = sizing

    cleanupRef.current = () => {
      if (entry.sizing === sizing) entry.sizing = undefined
      sizing.dispose()
    }
  }, [sessionId, pid])

  useEffect(() => {
    attach()
    return () => {
      if (cleanupRef.current) {
        cleanupRef.current()
        cleanupRef.current = null
      }
    }
  }, [attach])

  // Focus the terminal when it becomes the focused pane
  useEffect(() => {
    if (!isFocused) return
    const cached = terminalCache.get(sessionId)
    if (cached) {
      const frame = requestAnimationFrame(() => {
        // Leaving Focus Mode for Ctrl+K reattaches this pane beneath the search field.
        if (!document.activeElement?.matches('.search-input')) cached.terminal.focus()
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [sessionId, pid, isFocused])

  // Dictation input overlay — scoped to this panel
  const [dictationOpen, setDictationOpen] = useState(false)
  const [dictationValue, setDictationValue] = useState('')
  const dictationRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail === sessionId) {
        setDictationOpen(true)
        setDictationValue('')
      }
    }
    window.addEventListener('sorcerer:dictation', handler)
    return () => window.removeEventListener('sorcerer:dictation', handler)
  }, [sessionId])

  useEffect(() => {
    if (dictationOpen && dictationRef.current) {
      dictationRef.current.focus()
    }
  }, [dictationOpen])

  const closeDictation = () => {
    setDictationOpen(false)
    setDictationValue('')
    const cached = terminalCache.get(sessionId)
    if (cached) cached.terminal.focus()
  }

  const sendDictation = () => {
    const text = dictationValue.trim()
    if (!text) return
    getApi().terminal.write(sessionId, text)
    closeDictation()
  }

  return (
    <div className="terminal-container">
      <div ref={containerRef} className="terminal-xterm" />
      {dictationOpen && (
        <div className="dictation-panel-overlay" onClick={(e) => { if (e.target === e.currentTarget) closeDictation() }}>
          <div className="dictation-box">
            <input
              ref={dictationRef}
              className="dictation-input"
              type="text"
              value={dictationValue}
              onChange={(e) => setDictationValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); sendDictation() }
                else if (e.key === 'Escape') closeDictation()
              }}
              placeholder="Type or dictate, then press Enter..."
              spellCheck={false}
              autoComplete="off"
            />
            <div className="dictation-hint">
              <kbd>Enter</kbd> type <kbd>Esc</kbd> cancel
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function disposeTerminal(sessionId: string) {
  const cached = terminalCache.get(sessionId)
  if (cached) {
    cached.sizing?.dispose()
    if (cached._ipcCleanup) cached._ipcCleanup()
    cached.terminal.dispose()
    terminalCache.delete(sessionId)
  }
}
