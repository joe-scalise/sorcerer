export type MarkdownBlockKind =
  | 'blank'
  | 'heading'
  | 'code'
  | 'blockquote'
  | 'list'
  | 'table'
  | 'hr'
  | 'paragraph'

export interface MarkdownBlock {
  id: string
  kind: MarkdownBlockKind
  raw: string
}

export type InlineFormatKind = 'bold' | 'italic' | 'code' | 'link'

export interface InlineFormatResult {
  value: string
  selectionStart: number
  selectionEnd: number
}

interface ParsedLine {
  full: string
  text: string
  eol: string
}

const LINE_RE = /[^\r\n]*(?:\r\n|\r|\n|$)/g
const BLANK_LINE_RE = /^[ \t]*$/
const ATX_HEADING_RE = /^ {0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/
const SETEXT_UNDERLINE_RE = /^ {0,3}(?:=+|-+)[ \t]*$/
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const BLOCKQUOTE_RE = /^ {0,3}>/
const UNORDERED_LIST_RE = /^ {0,3}[-*+][ \t]+/
const ORDERED_LIST_RE = /^ {0,3}\d{1,9}[.)][ \t]+/
const ANY_LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/
const INDENTED_CONTENT_RE = /^[ \t]+\S/
const TABLE_DELIM_RE = /^[ \t]*\|?[ \t]*:?-{1,}:?[ \t]*(?:\|[ \t]*:?-{1,}:?[ \t]*)*\|?[ \t]*$/
const TASK_CHECKBOX_LINE_RE = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\])(?=[ \t]|$)/

function splitLinesLossless(markdown: string): ParsedLine[] {
  if (markdown.length === 0) return []
  const lines: ParsedLine[] = []
  LINE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LINE_RE.exec(markdown)) !== null) {
    const full = match[0]
    if (full.length === 0) break
    let eol = ''
    if (full.endsWith('\r\n')) eol = '\r\n'
    else if (full.endsWith('\n')) eol = '\n'
    else if (full.endsWith('\r')) eol = '\r'
    lines.push({
      full,
      text: eol.length > 0 ? full.slice(0, -eol.length) : full,
      eol
    })
  }
  return lines
}

function matchFenceOpen(line: string): { char: '`' | '~'; length: number } | null {
  const m = FENCE_OPEN_RE.exec(line)
  if (!m) return null
  const fence = m[1]
  const rest = m[2]
  const char = fence[0] as '`' | '~'
  // Per CommonMark, backtick fence info strings cannot contain backticks.
  if (char === '`' && rest.includes('`')) return null
  return { char, length: fence.length }
}

function isFenceClose(line: string, char: '`' | '~', minLength: number): boolean {
  const trimmed = line.replace(/^ {0,3}/, '').replace(/[ \t]*$/, '')
  if (trimmed.length < minLength) return false
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] !== char) return false
  }
  return true
}

function isListItemLine(line: string): boolean {
  if (HR_RE.test(line)) return false
  return UNORDERED_LIST_RE.test(line) || ORDERED_LIST_RE.test(line)
}

function isTableStart(lines: ParsedLine[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  const header = lines[index].text
  const delimiter = lines[index + 1].text
  if (BLANK_LINE_RE.test(header)) return false
  if (!TABLE_DELIM_RE.test(delimiter)) return false
  const hasPipeInHeader = header.includes('|')
  const hasPipeInDelimiter = delimiter.includes('|')
  return hasPipeInHeader && hasPipeInDelimiter
}

function isBlockInterruptingLine(lines: ParsedLine[], index: number): boolean {
  const line = lines[index].text
  if (matchFenceOpen(line)) return true
  if (ATX_HEADING_RE.test(line)) return true
  if (HR_RE.test(line)) return true
  if (BLOCKQUOTE_RE.test(line)) return true
  if (isListItemLine(line)) return true
  if (isTableStart(lines, index)) return true
  return false
}

function joinBlockRaw(lines: ParsedLine[], start: number, end: number): string {
  let raw = ''
  for (let i = start; i < end; i++) {
    raw += lines[i].full
  }
  raw += lines[end].text
  return raw
}

/**
 * Parse markdown into contiguous blocks with exact lossless round-trip:
 * `serializeMarkdownBlocks(parseMarkdownBlocks(raw)) === raw` for every input.
 */
export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  if (markdown.length === 0) return []

  const lines = splitLinesLossless(markdown)
  const blocks: MarkdownBlock[] = []
  let i = 0
  let pendingBlank = ''

  const flushBlank = (): void => {
    if (pendingBlank.length > 0) {
      blocks.push({
        id: `block-${blocks.length}`,
        kind: 'blank',
        raw: pendingBlank
      })
      pendingBlank = ''
    }
  }

  const pushBlock = (kind: Exclude<MarkdownBlockKind, 'blank'>, start: number, end: number): void => {
    flushBlank()
    blocks.push({
      id: `block-${blocks.length}`,
      kind,
      raw: joinBlockRaw(lines, start, end)
    })
    if (lines[end].eol.length > 0) {
      pendingBlank += lines[end].eol
    }
  }

  while (i < lines.length) {
    const line = lines[i].text

    // Blank / whitespace-only lines
    if (BLANK_LINE_RE.test(line)) {
      pendingBlank += lines[i].full
      i++
      continue
    }

    // Fenced code block (may contain blank lines and any markdown syntax)
    const fence = matchFenceOpen(line)
    if (fence) {
      const start = i
      let end = i
      i++
      while (i < lines.length) {
        end = i
        if (isFenceClose(lines[i].text, fence.char, fence.length)) {
          i++
          break
        }
        i++
      }
      pushBlock('code', start, end)
      continue
    }

    // ATX heading
    if (ATX_HEADING_RE.test(line)) {
      pushBlock('heading', i, i)
      i++
      continue
    }

    // Thematic break / horizontal rule
    if (HR_RE.test(line)) {
      pushBlock('hr', i, i)
      i++
      continue
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const start = i
      let end = i
      i++
      while (i < lines.length) {
        const nextLine = lines[i].text
        if (BLANK_LINE_RE.test(nextLine)) break
        if (BLOCKQUOTE_RE.test(nextLine)) {
          end = i
          i++
          continue
        }
        if (isBlockInterruptingLine(lines, i)) break
        end = i
        i++
      }
      pushBlock('blockquote', start, end)
      continue
    }

    // GFM table
    if (isTableStart(lines, i)) {
      const start = i
      let end = i + 1
      i += 2
      while (i < lines.length) {
        const nextLine = lines[i].text
        if (BLANK_LINE_RE.test(nextLine)) break
        if (matchFenceOpen(nextLine) || ATX_HEADING_RE.test(nextLine) || HR_RE.test(nextLine) || BLOCKQUOTE_RE.test(nextLine)) {
          break
        }
        if (!nextLine.includes('|')) break
        end = i
        i++
      }
      pushBlock('table', start, end)
      continue
    }

    // List / task list
    if (isListItemLine(line)) {
      const start = i
      let end = i
      i++
      while (i < lines.length) {
        const nextLine = lines[i].text
        if (BLANK_LINE_RE.test(nextLine)) {
          // Keep indented continuation blocks (e.g., nested paragraphs/lists) inside the list.
          let lookahead = i + 1
          while (lookahead < lines.length && BLANK_LINE_RE.test(lines[lookahead].text)) {
            lookahead++
          }
          if (lookahead < lines.length && INDENTED_CONTENT_RE.test(lines[lookahead].text)) {
            end = lookahead
            i = lookahead + 1
            continue
          }
          break
        }
        if (ANY_LIST_ITEM_RE.test(nextLine) && !HR_RE.test(nextLine)) {
          end = i
          i++
          continue
        }
        if (INDENTED_CONTENT_RE.test(nextLine)) {
          end = i
          i++
          continue
        }
        if (isBlockInterruptingLine(lines, i)) break
        end = i
        i++
      }
      pushBlock('list', start, end)
      continue
    }

    // Paragraph (or setext heading when followed by `===` / `---`)
    const start = i
    let end = i
    let kind: Exclude<MarkdownBlockKind, 'blank'> = 'paragraph'
    i++
    while (i < lines.length) {
      const nextLine = lines[i].text
      if (BLANK_LINE_RE.test(nextLine)) break
      if (SETEXT_UNDERLINE_RE.test(nextLine)) {
        end = i
        kind = 'heading'
        i++
        break
      }
      if (isBlockInterruptingLine(lines, i)) break
      end = i
      i++
    }
    pushBlock(kind, start, end)
  }

  flushBlank()
  return blocks
}

/**
 * Losslessly serialize markdown blocks back to the exact original string.
 */
export function serializeMarkdownBlocks(blocks: MarkdownBlock[]): string {
  let result = ''
  for (let i = 0; i < blocks.length; i++) {
    result += blocks[i].raw
  }
  return result
}

/**
 * Toggle the Nth GFM task list checkbox (`- [ ]`, `* [ ]`, `1. [ ]` <-> `[x]`)
 * inside a raw markdown block, ignoring lines inside fenced code blocks.
 */
export function toggleTaskCheckboxInBlock(blockRaw: string, checkboxIndex: number): string {
  if (checkboxIndex < 0 || blockRaw.length === 0) return blockRaw

  const lines = splitLinesLossless(blockRaw)
  let currentIndex = 0
  let fence: { char: '`' | '~'; length: number } | null = null
  let changed = false

  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i].text
    if (fence) {
      if (isFenceClose(lineText, fence.char, fence.length)) {
        fence = null
      }
      continue
    }

    const opened = matchFenceOpen(lineText)
    if (opened) {
      fence = opened
      continue
    }

    const match = TASK_CHECKBOX_LINE_RE.exec(lineText)
    if (!match) continue

    if (currentIndex === checkboxIndex) {
      const nextMark = match[2] === ' ' ? 'x' : ' '
      const updatedText = `${match[1]}${nextMark}${match[3]}${lineText.slice(match[0].length)}`
      lines[i].full = `${updatedText}${lines[i].eol}`
      changed = true
      break
    }
    currentIndex++
  }

  if (!changed) return blockRaw
  return lines.map((line) => line.full).join('')
}

/**
 * Check whether the given character offset falls inside a fenced code block.
 */
export function isOffsetInsideCodeFence(markdown: string, offset: number): boolean {
  const clamped = Math.max(0, Math.min(offset, markdown.length))
  const lines = splitLinesLossless(markdown)
  let pos = 0
  let fence: { char: '`' | '~'; length: number } | null = null

  for (let i = 0; i < lines.length; i++) {
    const lineStart = pos
    const lineEnd = pos + lines[i].full.length
    const lineText = lines[i].text

    if (fence) {
      if (clamped >= lineStart && clamped < lineEnd) {
        return true
      }
      if (isFenceClose(lineText, fence.char, fence.length)) {
        fence = null
      }
    } else {
      const opened = matchFenceOpen(lineText)
      if (opened) {
        fence = opened
        if (clamped > lineStart + lineText.length && clamped <= lineEnd) {
          return true
        }
      }
    }
    pos = lineEnd
  }

  return fence !== null && clamped >= markdown.length
}

function toggleWrap(
  text: string,
  start: number,
  end: number,
  marker: string,
  isItalicCheck = false
): InlineFormatResult {
  const len = marker.length
  const selected = text.slice(start, end)
  const before = text.slice(start - len, start)
  const after = text.slice(end, end + len)

  const countAdjacentStars = (pos: number, direction: -1 | 1): number => {
    let count = 0
    let idx = direction === -1 ? pos - 1 : pos
    while (idx >= 0 && idx < text.length && text[idx] === '*') {
      count++
      idx += direction
    }
    return count
  }

  const canUnwrapOuter =
    start >= len &&
    before === marker &&
    after === marker &&
    (!isItalicCheck || (countAdjacentStars(start, -1) % 2 === 1 && countAdjacentStars(end, 1) % 2 === 1))

  if (canUnwrapOuter) {
    const value = text.slice(0, start - len) + selected + text.slice(end + len)
    return {
      value,
      selectionStart: start - len,
      selectionEnd: end - len
    }
  }

  if (selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(len, -len)
    const canUnwrapInner = !isItalicCheck || (inner.length > 0 && !inner.startsWith('*') && !inner.endsWith('*'))
    if (canUnwrapInner) {
      const value = text.slice(0, start) + inner + text.slice(end)
      return {
        value,
        selectionStart: start,
        selectionEnd: start + inner.length
      }
    }
  }

  const value = text.slice(0, start) + marker + selected + marker + text.slice(end)
  return {
    value,
    selectionStart: start + len,
    selectionEnd: end + len
  }
}

/**
 * Apply or toggle inline Markdown formatting around the active selection.
 */
export function applyInlineFormat(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  kind: InlineFormatKind
): InlineFormatResult {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd, text.length))
  const end = Math.max(start, Math.min(Math.max(selectionStart, selectionEnd), text.length))

  switch (kind) {
    case 'bold':
      return toggleWrap(text, start, end, '**')
    case 'italic':
      return toggleWrap(text, start, end, '*', true)
    case 'code':
      return toggleWrap(text, start, end, '`')
    case 'link': {
      const selected = text.slice(start, end)
      if (/^https?:\/\/\S+$/i.test(selected)) {
        const replacement = `[](${selected})`
        return {
          value: text.slice(0, start) + replacement + text.slice(end),
          selectionStart: start + 1,
          selectionEnd: start + 1
        }
      }
      if (selected.length > 0) {
        const replacement = `[${selected}](https://)`
        const urlStart = start + selected.length + 3
        return {
          value: text.slice(0, start) + replacement + text.slice(end),
          selectionStart: urlStart,
          selectionEnd: urlStart + 8
        }
      }
      const replacement = `[](https://)`
      return {
        value: text.slice(0, start) + replacement + text.slice(end),
        selectionStart: start + 1,
        selectionEnd: start + 1
      }
    }
  }
}
