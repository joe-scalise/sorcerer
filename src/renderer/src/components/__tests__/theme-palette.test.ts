// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { applyTheme, THEMES, toXtermTheme } from '../../themes'

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map(v => v < 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

it('switches every built-in theme without leaking status colors or changing terminal ANSI colors', () => {
  const css = (prop: string) => document.documentElement.style.getPropertyValue('--' + prop)
  const all = Object.values(THEMES)
  for (const theme of [...all, ...all.reverse()]) {
    applyTheme(theme, { broadcast: false })
    const terminal = toXtermTheme(theme)
    for (const [status, ansi] of [['status-active', 'green'], ['status-idle', 'yellow'], ['status-waiting', 'blue']] as const) {
      expect(css(status), theme.id).toBe(theme.colors[status] ?? theme.terminal[ansi])
      expect(css(status), theme.id).not.toBe(theme.colors.accent)
      expect(terminal[ansi]).toBe(theme.terminal[ansi])
    }
    const bg = luminance(css('accent'))
    const fg = luminance(css('accent-contrast'))
    expect((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05), theme.id).toBeGreaterThanOrEqual(4.5)
  }
})
