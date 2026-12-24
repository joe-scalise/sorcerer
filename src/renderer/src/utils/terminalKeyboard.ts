/**
 * Escape sequence sent for Shift+Enter in AI provider sessions.
 *
 * Empirically verified across Antigravity (`agy`), Claude Code (`claude`),
 * Codex (`codex`), OpenCode (`opencode`), GitHub Copilot (`copilot`), and
 * legacy Gemini CLI (`gemini`) on Windows ConPTY (both VT_INPUT on and off)
 * and macOS/Linux PTYs, without requiring fake `CSI ? u` capability answers
 * that can alter Escape/Tab/Ctrl key handling in `@xterm/xterm` 6.0.
 */
export const PROVIDER_SHIFT_ENTER_SEQUENCE = '\x1b\r'

export function isShiftEnterEvent(
  e: Pick<
    KeyboardEvent,
    'key' | 'code' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey' | 'isComposing'
  >
): boolean {
  return (
    (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter') &&
    e.shiftKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.metaKey &&
    !e.isComposing
  )
}

/**
 * Only AI provider sessions and standalone agents receive `\x1b\r` on Shift+Enter.
 * `quick-terminal` shells stay on default `\r` so bash/zsh/cmd.exe never receive
 * escape garbage or unintended command submissions.
 */
export function supportsMultilineShiftEnter(sessionType?: string): boolean {
  return sessionType !== 'quick-terminal'
}

/**
 * Intercepts Shift+Enter for xterm's `attachCustomKeyEventHandler`.
 *
 * - `keydown`: prevents default, stops propagation, writes `\x1b\r`, returns `false`.
 * - `keypress`: prevents default, stops propagation, returns `false` so xterm 6.0
 *   does not leak a trailing `\r` via `_keyPress`.
 * - `keyup`: returns `true` so xterm resets `_keyDownSeen` / `_keyPressHandled`.
 * - Returns `null` when the event is not handled.
 */
export function handleShiftEnterKeyEvent(
  e: KeyboardEvent,
  opts: { enabled: boolean; write: (data: string) => void }
): boolean | null {
  if (!opts.enabled || !isShiftEnterEvent(e)) return null

  if (e.type === 'keydown') {
    e.preventDefault()
    e.stopPropagation()
    opts.write(PROVIDER_SHIFT_ENTER_SEQUENCE)
    return false
  }

  if (e.type === 'keypress') {
    e.preventDefault()
    e.stopPropagation()
    return false
  }

  if (e.type === 'keyup') {
    return true
  }

  return null
}
