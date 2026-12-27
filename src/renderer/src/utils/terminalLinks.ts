import type { IBufferRange, ILink, ILinkHandler, ILinkProvider, Terminal } from '@xterm/xterm'
import { getApi } from '../api/client'

/** Only allow plain http/https URLs without embedded credentials. */
export function isSafeTerminalWebUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
  } catch {
    return false
  }
}

function isMacPlatform(platform?: string): boolean {
  const resolved =
    platform ??
    (typeof document !== 'undefined' ? document.documentElement?.dataset?.platform : undefined) ??
    (typeof navigator !== 'undefined' ? `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}` : '')
  return /darwin|mac/i.test(resolved)
}

/** Require Cmd+Click on macOS and Ctrl+Click on Windows/Linux. */
export function isTerminalLinkModifierEvent(
  event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>,
  platform?: string
): boolean {
  return isMacPlatform(platform) ? Boolean(event.metaKey) : Boolean(event.ctrlKey)
}

export function getTerminalLinkModifierLabel(platform?: string): string {
  return isMacPlatform(platform) ? 'Cmd+Click' : 'Ctrl+Click'
}

/** Open a validated external web URL via Electron IPC or browser fallback. */
export async function openExternalTerminalUrl(url: string): Promise<void> {
  if (!isSafeTerminalWebUrl(url)) {
    throw new Error('Only HTTP and HTTPS links can be opened.')
  }

  let openExternal: ((target: string) => Promise<unknown>) | undefined
  try {
    const api = getApi()
    if (typeof api?.window?.openExternal === 'function') {
      openExternal = (target) => api.window.openExternal(target)
    }
  } catch {
    // Browser/remote client may not have initialized Electron preload API.
  }

  if (openExternal) {
    await openExternal(url)
    return
  }

  window.open(url, '_blank', 'noopener,noreferrer')
}

export interface ExtractedWebLink {
  startIndex: number
  endIndex: number
  url: string
}

const PLAIN_URL_REGEX = /https?:\/\/[^\s<>"'`\x00-\x1f\x7f]+/gi
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', "'", '"'])
const CLOSING_BRACKET_OPENERS: Record<string, string> = {
  ')': '(',
  ']': '[',
  '}': '{'
}

function countChar(text: string, char: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === char) count++
  }
  return count
}

function trimTrailingUrlNoise(raw: string): string {
  let url = raw
  while (url.length > 0) {
    const last = url[url.length - 1]
    if (TRAILING_PUNCTUATION.has(last)) {
      url = url.slice(0, -1)
      continue
    }
    const opener = CLOSING_BRACKET_OPENERS[last]
    if (opener && countChar(url, last) > countChar(url, opener)) {
      url = url.slice(0, -1)
      continue
    }
    break
  }
  return url
}

/** Extract plain-text http/https URLs from a terminal line while keeping balanced brackets. */
export function extractWebLinksFromLine(lineText: string): ExtractedWebLink[] {
  const links: ExtractedWebLink[] = []
  PLAIN_URL_REGEX.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = PLAIN_URL_REGEX.exec(lineText)) !== null) {
    const trimmed = trimTrailingUrlNoise(match[0])
    if (!trimmed || !isSafeTerminalWebUrl(trimmed)) continue
    links.push({
      startIndex: match.index,
      endIndex: match.index + trimmed.length,
      url: trimmed
    })
  }
  return links
}

export interface TerminalLinkHandlerOptions {
  onActivateUrl: (url: string) => void
  onHoverUrl?: (event: MouseEvent, url: string) => void
  onLeaveUrl?: () => void
}

/** Build an xterm ILinkHandler that activates strictly on Ctrl/Cmd+Click. */
export function createTerminalLinkHandler(options: TerminalLinkHandlerOptions): ILinkHandler {
  return {
    allowNonHttpProtocols: false,
    activate: (event: MouseEvent, uri: string) => {
      if (!isTerminalLinkModifierEvent(event)) return
      event.preventDefault()
      options.onActivateUrl(uri)
    },
    hover: (event: MouseEvent, uri: string) => {
      options.onHoverUrl?.(event, uri)
    },
    leave: () => {
      options.onLeaveUrl?.()
    }
  }
}

interface WrappedLineSegment {
  row: number
  startOffset: number
  endOffset: number
}

function mapOffsetToBufferCell(segments: WrappedLineSegment[], offset: number): { x: number; y: number } | null {
  for (const seg of segments) {
    if (offset >= seg.startOffset && offset < seg.endOffset) {
      return { x: offset - seg.startOffset + 1, y: seg.row + 1 }
    }
  }
  return null
}

/** Zero-dependency ILinkProvider for plain-text http/https URLs (including soft-wrapped lines). */
export function createWebLinkProvider(terminal: Terminal, handler: ILinkHandler): ILinkProvider {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void) {
      const buffer = terminal.buffer?.active
      const requestedRow = bufferLineNumber - 1
      if (!buffer || requestedRow < 0 || !buffer.getLine(requestedRow)) {
        callback(undefined)
        return
      }

      let startRow = requestedRow
      while (startRow > 0 && buffer.getLine(startRow)?.isWrapped) {
        startRow -= 1
      }

      const segments: WrappedLineSegment[] = []
      let logicalText = ''
      let row = startRow
      while (row - startRow <= 200) {
        const line = buffer.getLine(row)
        if (!line) break
        const hasContinuation = Boolean(buffer.getLine(row + 1)?.isWrapped)
        const segmentText = line.translateToString(!hasContinuation)
        const startOffset = logicalText.length
        logicalText += segmentText
        segments.push({ row, startOffset, endOffset: logicalText.length })
        if (!hasContinuation) break
        row += 1
      }

      const matches = extractWebLinksFromLine(logicalText)
      if (matches.length === 0) {
        callback(undefined)
        return
      }

      const links: ILink[] = []
      for (const match of matches) {
        const start = mapOffsetToBufferCell(segments, match.startIndex)
        const end = mapOffsetToBufferCell(segments, match.endIndex - 1)
        if (!start || !end) continue
        if (start.y > bufferLineNumber || end.y < bufferLineNumber) continue
        const range: IBufferRange = { start, end }
        links.push({
          range,
          text: match.url,
          activate: (event, text) => handler.activate(event, text, range),
          hover: handler.hover ? (event, text) => handler.hover!(event, text, range) : undefined,
          leave: handler.leave ? (event, text) => handler.leave!(event, text, range) : undefined
        })
      }

      callback(links.length > 0 ? links : undefined)
    }
  }
}

export interface TerminalLinkTooltipController {
  show: (event: MouseEvent, url: string) => void
  hide: () => void
  dispose: () => void
}

/** Lightweight DOM hover tooltip showing the real target URL for hovered links. */
export function createTerminalLinkTooltip(getHost: () => HTMLElement | null | undefined): TerminalLinkTooltipController {
  let tooltipEl: HTMLDivElement | null = null
  let urlEl: HTMLSpanElement | null = null
  let hintEl: HTMLSpanElement | null = null

  const ensureElement = (): HTMLElement | null => {
    if (typeof document === 'undefined') return null
    const host = getHost()
    if (!host) return null
    if (!tooltipEl) {
      tooltipEl = document.createElement('div')
      tooltipEl.className = 'terminal-link-tooltip xterm-hover'
      tooltipEl.setAttribute('role', 'tooltip')
      tooltipEl.hidden = true

      urlEl = document.createElement('span')
      urlEl.className = 'terminal-link-tooltip__url'

      hintEl = document.createElement('span')
      hintEl.className = 'terminal-link-tooltip__hint'

      tooltipEl.append(urlEl, hintEl)
    }
    if (tooltipEl.parentElement !== host) {
      host.appendChild(tooltipEl)
    }
    return host
  }

  return {
    show: (event: MouseEvent, url: string) => {
      const host = ensureElement()
      if (!host || !tooltipEl || !urlEl || !hintEl) return

      urlEl.textContent = url
      hintEl.textContent = `${getTerminalLinkModifierLabel()} to open`
      tooltipEl.hidden = false

      const hostRect = host.getBoundingClientRect()
      const tooltipWidth = tooltipEl.offsetWidth
      const tooltipHeight = tooltipEl.offsetHeight
      const padding = 8

      let left = event.clientX - hostRect.left + 12
      if (left + tooltipWidth > hostRect.width - padding) {
        left = Math.max(padding, hostRect.width - tooltipWidth - padding)
      }
      left = Math.max(padding, left)

      let top = event.clientY - hostRect.top - tooltipHeight - 10
      if (top < padding) {
        top = Math.min(hostRect.height - tooltipHeight - padding, event.clientY - hostRect.top + 18)
      }
      top = Math.max(padding, top)

      tooltipEl.style.left = `${Math.round(left)}px`
      tooltipEl.style.top = `${Math.round(top)}px`
    },
    hide: () => {
      if (tooltipEl) tooltipEl.hidden = true
    },
    dispose: () => {
      tooltipEl?.remove()
      tooltipEl = null
      urlEl = null
      hintEl = null
    }
  }
}
