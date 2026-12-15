import type { FitAddon } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'

// A newly attached pane needs an initial PTY size even when xterm was cached.
// Once attached, pixel changes within the same cell need no native resize.
export function observeTerminalSize(
  element: HTMLElement,
  terminal: Terminal,
  fitAddon: FitAddon,
  resize: (cols: number, rows: number) => void
) {
  let visible = false
  let disposed = false
  let lastCols = 0
  let lastRows = 0
  const fit = () => {
    if (disposed || !visible) return
    try {
      fitAddon.fit()
    } catch {
      // The pane can be detached during a layout transition.
      return
    }
    const { cols, rows } = terminal
    if (cols === lastCols && rows === lastRows) return
    resize(cols, rows)
    lastCols = cols
    lastRows = rows
  }
  const observer = new ResizeObserver(([pane]) => {
    visible = pane.contentRect.width > 0 && pane.contentRect.height > 0
    fit()
  })
  observer.observe(element)
  return {
    fit,
    dispose() {
      disposed = true
      observer.disconnect()
    }
  }
}
