// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  PROVIDER_SHIFT_ENTER_SEQUENCE,
  handleShiftEnterKeyEvent,
  isShiftEnterEvent,
  supportsMultilineShiftEnter
} from '../terminalKeyboard'

const AI_PROVIDERS = [
  'claude',
  'antigravity',
  'gemini',
  'codex',
  'opencode',
  'copilot'
] as const

function makeKeyEvent(type: string, init: KeyboardEventInit & { isComposing?: boolean } = {}) {
  const event = new KeyboardEvent(type, { cancelable: true, bubbles: true, ...init })
  if (init.isComposing !== undefined) {
    Object.defineProperty(event, 'isComposing', { value: init.isComposing })
  }
  const preventDefault = vi.spyOn(event, 'preventDefault')
  const stopPropagation = vi.spyOn(event, 'stopPropagation')
  return { event, preventDefault, stopPropagation }
}

describe('terminalKeyboard Shift+Enter multiline handling', () => {
  it('uses ESC+CR as the universal provider Shift+Enter sequence', () => {
    expect(PROVIDER_SHIFT_ENTER_SEQUENCE).toBe('\x1b\r')
  })

  it('enables Shift+Enter multiline for all AI sessions and standalone agents, and disables it for quick-terminal', () => {
    for (const provider of AI_PROVIDERS) {
      expect(supportsMultilineShiftEnter('session'), provider).toBe(true)
    }
    expect(supportsMultilineShiftEnter(undefined)).toBe(true)
    expect(supportsMultilineShiftEnter('quick-terminal')).toBe(false)
  })

  it.each([...AI_PROVIDERS, 'standalone-agent'])(
    'sends \\x1b\\r on keydown, blocks keypress leak, and allows keyup for %s',
    () => {
      const write = vi.fn()
      const opts = { enabled: supportsMultilineShiftEnter('session'), write }

      const down = makeKeyEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true })
      expect(handleShiftEnterKeyEvent(down.event, opts)).toBe(false)
      expect(down.preventDefault).toHaveBeenCalledOnce()
      expect(down.stopPropagation).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledExactlyOnceWith('\x1b\r')

      const press = makeKeyEvent('keypress', { key: 'Enter', code: 'Enter', shiftKey: true })
      expect(handleShiftEnterKeyEvent(press.event, opts)).toBe(false)
      expect(press.preventDefault).toHaveBeenCalledOnce()
      expect(press.stopPropagation).toHaveBeenCalledOnce()
      expect(write).toHaveBeenCalledOnce()

      const up = makeKeyEvent('keyup', { key: 'Enter', code: 'Enter', shiftKey: true })
      expect(handleShiftEnterKeyEvent(up.event, opts)).toBe(true)
      expect(up.preventDefault).not.toHaveBeenCalled()
      expect(up.stopPropagation).not.toHaveBeenCalled()
      expect(write).toHaveBeenCalledOnce()
    }
  )

  it('supports Shift+NumpadEnter', () => {
    const write = vi.fn()
    const down = makeKeyEvent('keydown', { key: 'Enter', code: 'NumpadEnter', shiftKey: true })
    expect(isShiftEnterEvent(down.event)).toBe(true)
    expect(handleShiftEnterKeyEvent(down.event, { enabled: true, write })).toBe(false)
    expect(down.preventDefault).toHaveBeenCalledOnce()
    expect(down.stopPropagation).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledExactlyOnceWith('\x1b\r')

    const codeOnly = makeKeyEvent('keydown', { key: '', code: 'NumpadEnter', shiftKey: true })
    expect(isShiftEnterEvent(codeOnly.event)).toBe(true)
  })

  it.each([
    ['plain Enter', { key: 'Enter', code: 'Enter' }],
    ['Ctrl+Enter', { key: 'Enter', code: 'Enter', ctrlKey: true }],
    ['Alt+Enter', { key: 'Enter', code: 'Enter', altKey: true }],
    ['Meta+Enter', { key: 'Enter', code: 'Enter', metaKey: true }],
    ['Ctrl+Shift+Enter', { key: 'Enter', code: 'Enter', shiftKey: true, ctrlKey: true }],
    ['Alt+Shift+Enter', { key: 'Enter', code: 'Enter', shiftKey: true, altKey: true }],
    ['Meta+Shift+Enter', { key: 'Enter', code: 'Enter', shiftKey: true, metaKey: true }],
    ['IME composing Shift+Enter', { key: 'Enter', code: 'Enter', shiftKey: true, isComposing: true }],
    ['non-Enter with Shift', { key: 'a', code: 'KeyA', shiftKey: true }]
  ])('ignores %s', (_label, init) => {
    const write = vi.fn()
    const down = makeKeyEvent('keydown', init)
    expect(isShiftEnterEvent(down.event)).toBe(false)
    expect(handleShiftEnterKeyEvent(down.event, { enabled: true, write })).toBeNull()
    expect(down.preventDefault).not.toHaveBeenCalled()
    expect(down.stopPropagation).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })

  it('ignores Shift+Enter when disabled (quick-terminal)', () => {
    const write = vi.fn()
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const ev = makeKeyEvent(type, { key: 'Enter', code: 'Enter', shiftKey: true })
      expect(handleShiftEnterKeyEvent(ev.event, { enabled: supportsMultilineShiftEnter('quick-terminal'), write })).toBeNull()
      expect(ev.preventDefault).not.toHaveBeenCalled()
      expect(ev.stopPropagation).not.toHaveBeenCalled()
    }
    expect(write).not.toHaveBeenCalled()
  })

  it('returns null for unrelated event types', () => {
    const write = vi.fn()
    const ev = makeKeyEvent('input', { key: 'Enter', code: 'Enter', shiftKey: true })
    expect(handleShiftEnterKeyEvent(ev.event, { enabled: true, write })).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })
})
