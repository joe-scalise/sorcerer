// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTerminalLinkHandler,
  createWebLinkProvider,
  extractWebLinksFromLine,
  getTerminalLinkModifierLabel,
  isSafeTerminalWebUrl,
  isTerminalLinkModifierEvent,
  openExternalTerminalUrl
} from '../terminalLinks'

const openExternalMock = vi.fn()
const getApiMock = vi.fn()

vi.mock('../../api/client', () => ({
  getApi: () => getApiMock()
}))

beforeEach(() => {
  vi.clearAllMocks()
  openExternalMock.mockResolvedValue(undefined)
  getApiMock.mockReturnValue({
    window: { openExternal: openExternalMock }
  })
  delete document.documentElement.dataset.platform
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isSafeTerminalWebUrl', () => {
  it('allows standard http and https URLs', () => {
    expect(isSafeTerminalWebUrl('https://example.com/path?a=1#b')).toBe(true)
    expect(isSafeTerminalWebUrl('http://localhost:3000/docs')).toBe(true)
  })

  it('rejects non-http protocols, credentialed URLs, and invalid values', () => {
    expect(isSafeTerminalWebUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeTerminalWebUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeTerminalWebUrl('mailto:test@example.com')).toBe(false)
    expect(isSafeTerminalWebUrl('https://user:pass@example.com')).toBe(false)
    expect(isSafeTerminalWebUrl('https://user@example.com')).toBe(false)
    expect(isSafeTerminalWebUrl('not a url')).toBe(false)
    expect(isSafeTerminalWebUrl(null)).toBe(false)
    expect(isSafeTerminalWebUrl(123)).toBe(false)
  })
})

describe('isTerminalLinkModifierEvent', () => {
  it('requires Ctrl on Windows/Linux and Cmd on macOS', () => {
    expect(isTerminalLinkModifierEvent({ ctrlKey: true, metaKey: false }, 'win32')).toBe(true)
    expect(isTerminalLinkModifierEvent({ ctrlKey: false, metaKey: true }, 'win32')).toBe(false)
    expect(isTerminalLinkModifierEvent({ ctrlKey: false, metaKey: false }, 'win32')).toBe(false)

    expect(isTerminalLinkModifierEvent({ ctrlKey: true, metaKey: false }, 'linux')).toBe(true)
    expect(isTerminalLinkModifierEvent({ ctrlKey: false, metaKey: true }, 'linux')).toBe(false)

    expect(isTerminalLinkModifierEvent({ ctrlKey: false, metaKey: true }, 'darwin')).toBe(true)
    expect(isTerminalLinkModifierEvent({ ctrlKey: true, metaKey: false }, 'darwin')).toBe(false)
    expect(isTerminalLinkModifierEvent({ ctrlKey: false, metaKey: true }, 'MacIntel')).toBe(true)
  })

  it('returns platform-appropriate modifier labels', () => {
    expect(getTerminalLinkModifierLabel('win32')).toBe('Ctrl+Click')
    expect(getTerminalLinkModifierLabel('linux')).toBe('Ctrl+Click')
    expect(getTerminalLinkModifierLabel('darwin')).toBe('Cmd+Click')
  })
})

describe('extractWebLinksFromLine', () => {
  it('extracts plain URLs and trims trailing sentence punctuation and unmatched brackets', () => {
    expect(extractWebLinksFromLine('See https://example.com/docs.')).toEqual([
      { startIndex: 4, endIndex: 28, url: 'https://example.com/docs' }
    ])
    expect(extractWebLinksFromLine('Visit (https://example.com/a), [https://example.com/b]; {https://example.com/c}:')).toEqual([
      { startIndex: 7, endIndex: 28, url: 'https://example.com/a' },
      { startIndex: 32, endIndex: 53, url: 'https://example.com/b' },
      { startIndex: 57, endIndex: 78, url: 'https://example.com/c' }
    ])
    expect(extractWebLinksFromLine('Check "https://example.com/x!", \'https://example.com/y?\'')).toEqual([
      { startIndex: 7, endIndex: 28, url: 'https://example.com/x' },
      { startIndex: 33, endIndex: 54, url: 'https://example.com/y' }
    ])
  })

  it('preserves balanced parentheses such as Wikipedia URLs', () => {
    const line = 'Read https://en.wikipedia.org/wiki/Electron_(software_framework).'
    expect(extractWebLinksFromLine(line)).toEqual([
      { startIndex: 5, endIndex: 64, url: 'https://en.wikipedia.org/wiki/Electron_(software_framework)' }
    ])
  })

  it('skips unsafe or credentialed URLs', () => {
    expect(extractWebLinksFromLine('http://admin:secret@example.com/panel file:///tmp/a')).toEqual([])
  })
})

describe('openExternalTerminalUrl', () => {
  it('calls Electron window.openExternal instead of window.open', async () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    await openExternalTerminalUrl('https://github.com/joe-scalise/sorcerer')

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith('https://github.com/joe-scalise/sorcerer')
    expect(windowOpenSpy).not.toHaveBeenCalled()
  })

  it('falls back to window.open with explicit URL and noopener,noreferrer when openExternal is unavailable', async () => {
    getApiMock.mockReturnValue({ window: {} })
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    await openExternalTerminalUrl('https://example.com/remote')

    expect(windowOpenSpy).toHaveBeenCalledExactlyOnceWith(
      'https://example.com/remote',
      '_blank',
      'noopener,noreferrer'
    )
  })

  it('rejects non-http URLs without opening anything', async () => {
    const windowOpenSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    await expect(openExternalTerminalUrl('javascript:alert(1)')).rejects.toThrow(/HTTP and HTTPS/i)
    expect(openExternalMock).not.toHaveBeenCalled()
    expect(windowOpenSpy).not.toHaveBeenCalled()
  })
})

describe('createTerminalLinkHandler and createWebLinkProvider', () => {
  it('ignores bare clicks and activates only on modifier clicks', () => {
    document.documentElement.dataset.platform = 'win32'
    const onActivateUrl = vi.fn()
    const onHoverUrl = vi.fn()
    const onLeaveUrl = vi.fn()
    const handler = createTerminalLinkHandler({ onActivateUrl, onHoverUrl, onLeaveUrl })
    const range = { start: { x: 1, y: 1 }, end: { x: 19, y: 1 } }

    expect(handler.allowNonHttpProtocols).toBe(false)

    const bareClick = new MouseEvent('click', { ctrlKey: false, metaKey: false, cancelable: true })
    handler.activate(bareClick, 'https://example.com', range)
    expect(onActivateUrl).not.toHaveBeenCalled()
    expect(bareClick.defaultPrevented).toBe(false)

    const ctrlClick = new MouseEvent('click', { ctrlKey: true, metaKey: false, cancelable: true })
    handler.activate(ctrlClick, 'https://example.com', range)
    expect(onActivateUrl).toHaveBeenCalledExactlyOnceWith('https://example.com')
    expect(ctrlClick.defaultPrevented).toBe(true)

    const hoverEvent = new MouseEvent('mousemove')
    handler.hover?.(hoverEvent, 'https://example.com', range)
    expect(onHoverUrl).toHaveBeenCalledExactlyOnceWith(hoverEvent, 'https://example.com')

    handler.leave?.(hoverEvent, 'https://example.com', range)
    expect(onLeaveUrl).toHaveBeenCalledOnce()
  })

  it('provides 1-based buffer links wired to the handler', () => {
    document.documentElement.dataset.platform = 'darwin'
    const onActivateUrl = vi.fn()
    const handler = createTerminalLinkHandler({ onActivateUrl })
    const fakeTerminal = {
      buffer: {
        active: {
          getLine: (index: number) =>
            index === 2
              ? { translateToString: () => 'Docs: https://example.com/guide.' }
              : undefined
        }
      }
    } as any

    const provider = createWebLinkProvider(fakeTerminal, handler)
    const callback = vi.fn()
    provider.provideLinks(3, callback)

    const links = callback.mock.calls[0][0]
    expect(links).toHaveLength(1)
    expect(links[0].text).toBe('https://example.com/guide')
    expect(links[0].range).toEqual({
      start: { x: 7, y: 3 },
      end: { x: 31, y: 3 }
    })

    const bare = new MouseEvent('click', { metaKey: false, cancelable: true })
    links[0].activate(bare, links[0].text)
    expect(onActivateUrl).not.toHaveBeenCalled()

    const cmd = new MouseEvent('click', { metaKey: true, cancelable: true })
    links[0].activate(cmd, links[0].text)
    expect(onActivateUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/guide')
  })

  it('reconstructs soft-wrapped URLs across multiple buffer rows with full IBufferRange', () => {
    document.documentElement.dataset.platform = 'win32'
    const onActivateUrl = vi.fn()
    const handler = createTerminalLinkHandler({ onActivateUrl })
    const rows = [
      { isWrapped: false, text: 'header' },
      { isWrapped: false, text: 'See https://example.com/very/long/' },
      { isWrapped: true, text: 'path/that/wraps/across/multiple/' },
      { isWrapped: true, text: 'terminal-rows?foo=bar.   ' }
    ]
    const fakeTerminal = {
      buffer: {
        active: {
          getLine: (index: number) => {
            const row = rows[index]
            if (!row) return undefined
            return {
              isWrapped: row.isWrapped,
              translateToString: (trimRight?: boolean) => (trimRight ? row.text.trimEnd() : row.text)
            }
          }
        }
      }
    } as any

    const provider = createWebLinkProvider(fakeTerminal, handler)
    const expectedUrl = 'https://example.com/very/long/path/that/wraps/across/multiple/terminal-rows?foo=bar'
    const expectedRange = {
      start: { x: 5, y: 2 },
      end: { x: 21, y: 4 }
    }

    for (const lineNumber of [2, 3, 4]) {
      const callback = vi.fn()
      provider.provideLinks(lineNumber, callback)
      const links = callback.mock.calls[0][0]
      expect(links, `line ${lineNumber}`).toHaveLength(1)
      expect(links[0].text).toBe(expectedUrl)
      expect(links[0].range).toEqual(expectedRange)
    }

    const middleCallback = vi.fn()
    provider.provideLinks(3, middleCallback)
    const ctrl = new MouseEvent('click', { ctrlKey: true, cancelable: true })
    middleCallback.mock.calls[0][0][0].activate(ctrl, middleCallback.mock.calls[0][0][0].text)
    expect(onActivateUrl).toHaveBeenCalledExactlyOnceWith(expectedUrl)
  })
})
