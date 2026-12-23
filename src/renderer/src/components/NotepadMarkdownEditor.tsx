import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  applyInlineFormat,
  isOffsetInsideCodeFence,
  parseMarkdownBlocks,
  toggleTaskCheckboxInBlock,
  type InlineFormatKind,
  type MarkdownBlock,
  type MarkdownBlockKind
} from '../utils/markdownBlocks'
import {
  getCheckboxIndexInContainer,
  isSafeNotepadHref,
  renderNotepadMarkdown
} from '../utils/renderNotepadMarkdown'

export interface NotepadMarkdownEditorProps {
  value: string
  onChange: (next: string) => void
  onBlur?: () => void
  mode?: 'live' | 'source'
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  autoFocus?: boolean
  onOpenLink?: (href: string) => void
}

interface PositionedBlock {
  block: MarkdownBlock
  start: number
  end: number
}

interface ActiveEdit {
  prefix: string
  draft: string
  suffix: string
  kind: MarkdownBlockKind
  /** Exact full string matching the current controlled `value` prop. */
  lastEmittedValue: string
  /** True when editing an un-emitted virtual trailing block (e.g. after clicking below the last block). */
  isVirtualTrailing: boolean
}

function getPositionedBlocks(markdown: string): PositionedBlock[] {
  const blocks = parseMarkdownBlocks(markdown)
  const positioned: PositionedBlock[] = []
  let offset = 0
  for (const block of blocks) {
    const start = offset
    const end = start + block.raw.length
    positioned.push({ block, start, end })
    offset = end
  }
  return positioned
}

function inferDraftKind(draft: string): MarkdownBlockKind {
  if (draft.length === 0) return 'paragraph'
  const blocks = parseMarkdownBlocks(draft)
  const firstContent = blocks.find((block) => block.kind !== 'blank')
  return firstContent ? firstContent.kind : 'paragraph'
}

function countLineBreaks(raw: string): number {
  const matches = raw.match(/\r\n|\r|\n/g)
  return matches ? matches.length : 0
}

function resizeTextarea(el: HTMLTextAreaElement | null): void {
  if (!el) return
  el.style.height = 'auto'
  if (el.scrollHeight > 0) {
    el.style.height = `${el.scrollHeight}px`
  }
}

function getShortcutFormatKind(e: React.KeyboardEvent<HTMLTextAreaElement>): InlineFormatKind | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return null
  const key = e.key.toLowerCase()
  if (key === 'b') return 'bold'
  if (key === 'i') return 'italic'
  if (key === 'k') return 'link'
  if (key === 'e' || e.key === '`') return 'code'
  return null
}

function applyIndentation(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  outdent: boolean
): { value: string; selectionStart: number; selectionEnd: number } {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd, text.length))
  const end = Math.max(start, Math.min(Math.max(selectionStart, selectionEnd), text.length))
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1
  const currentLineEndIdx = text.indexOf('\n', lineStart)
  const currentLineEnd = currentLineEndIdx === -1 ? text.length : currentLineEndIdx
  const currentLine = text.slice(lineStart, currentLineEnd)

  // Simple tab insertion when cursor is collapsed on a non-list line.
  if (!outdent && start === end && !/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/.test(currentLine)) {
    const value = `${text.slice(0, start)}  ${text.slice(end)}`
    return {
      value,
      selectionStart: start + 2,
      selectionEnd: start + 2
    }
  }

  const effectiveEnd = end > start && text[end - 1] === '\n' ? end - 1 : end
  const blockEndIdx = text.indexOf('\n', effectiveEnd)
  const blockEnd = blockEndIdx === -1 ? text.length : blockEndIdx
  const slice = text.slice(lineStart, blockEnd)
  const lines = slice.split('\n')

  let deltaFirstLine = 0
  let totalDelta = 0
  const updatedLines = lines.map((line, index) => {
    if (outdent) {
      let removed = 0
      if (line.startsWith('\t')) removed = 1
      else if (line.startsWith('  ')) removed = 2
      else if (line.startsWith(' ')) removed = 1
      if (index === 0) deltaFirstLine = -removed
      totalDelta -= removed
      return line.slice(removed)
    }
    if (index === 0) deltaFirstLine = 2
    totalDelta += 2
    return `  ${line}`
  })

  const value = `${text.slice(0, lineStart)}${updatedLines.join('\n')}${text.slice(blockEnd)}`
  const nextStart = Math.max(lineStart, start + deltaFirstLine)
  const nextEnd = Math.max(nextStart, end + totalDelta)
  return { value, selectionStart: nextStart, selectionEnd: nextEnd }
}

function getEffectiveText(active: ActiveEdit): string {
  return active.isVirtualTrailing ? active.lastEmittedValue : active.prefix + active.draft + active.suffix
}

interface PreviewBlockProps {
  positioned: PositionedBlock
  segment: 'full' | 'prefix' | 'suffix'
  disabled: boolean
  onActivate: (segment: 'full' | 'prefix' | 'suffix', start: number, end: number, raw: string) => void
  onToggleCheckbox: (
    segment: 'full' | 'prefix' | 'suffix',
    start: number,
    end: number,
    raw: string,
    checkboxIndex: number
  ) => void
  onOpenLink?: (href: string) => void
}

const PreviewBlock: React.FC<PreviewBlockProps> = React.memo(
  ({ positioned, segment, disabled, onActivate, onToggleCheckbox, onOpenLink }) => {
    const previewRef = useRef<HTMLDivElement>(null)
    const html = useMemo(() => renderNotepadMarkdown(positioned.block.raw), [positioned.block.raw])

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target instanceof HTMLInputElement && target.type === 'checkbox') {
        e.preventDefault()
        return
      }
      if (target.closest('a')) {
        e.preventDefault()
      }
    }

    const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
      const target = e.target as HTMLElement | null
      if (!target) return

      if (target instanceof HTMLInputElement && target.type === 'checkbox') {
        e.stopPropagation()
        if (disabled) {
          e.preventDefault()
          return
        }
        const container = previewRef.current
        if (!container) return
        const checkboxIndex = getCheckboxIndexInContainer(container, target)
        if (checkboxIndex >= 0) {
          onToggleCheckbox(segment, positioned.start, positioned.end, positioned.block.raw, checkboxIndex)
        }
        return
      }

      const anchor = target.closest('a')
      if (anchor) {
        const href = anchor.getAttribute('href')
        e.preventDefault()
        e.stopPropagation()
        if (href && isSafeNotepadHref(href)) {
          if (onOpenLink) {
            onOpenLink(href)
          } else {
            window.open(href, '_blank', 'noopener,noreferrer')
          }
        }
        return
      }

      if (disabled) return
      onActivate(segment, positioned.start, positioned.end, positioned.block.raw)
    }

    return (
      <div
        className={`notepad-md-block notepad-md-block--preview notepad-md-block--${positioned.block.kind}`}
        data-block-kind={positioned.block.kind}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
      >
        <div
          ref={previewRef}
          className="notepad-md-preview"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    )
  }
)
PreviewBlock.displayName = 'PreviewBlock'

export const NotepadMarkdownEditor: React.FC<NotepadMarkdownEditorProps> = ({
  value,
  onChange,
  onBlur,
  mode = 'live',
  placeholder,
  disabled = false,
  ariaLabel = 'Markdown note editor',
  autoFocus = false,
  onOpenLink
}) => {
  const rootRef = useRef<HTMLDivElement>(null)
  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const activeTextareaRef = useRef<HTMLTextAreaElement>(null)
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null)
  const internalMouseDownRef = useRef(false)
  const autoFocusedRef = useRef(false)
  const [activeEdit, setActiveEdit] = useState<ActiveEdit | null>(null)

  const fullBlocks = useMemo(() => getPositionedBlocks(value), [value])
  const prefixBlocks = useMemo(
    () => (activeEdit ? getPositionedBlocks(activeEdit.prefix) : []),
    [activeEdit?.prefix]
  )
  const suffixBlocks = useMemo(
    () => (activeEdit ? getPositionedBlocks(activeEdit.suffix) : []),
    [activeEdit?.suffix]
  )

  const queueSelection = useCallback((start: number, end = start) => {
    pendingSelectionRef.current = { start, end }
  }, [])

  // Clear local active block when switching modes or when `value` changes externally (e.g., switching notes).
  useEffect(() => {
    if (mode !== 'live' && activeEdit) {
      setActiveEdit(null)
    }
  }, [mode, activeEdit])

  useEffect(() => {
    if (activeEdit && value !== activeEdit.lastEmittedValue) {
      setActiveEdit(null)
    }
  }, [value, activeEdit])

  useEffect(() => {
    if (disabled && activeEdit) {
      setActiveEdit(null)
    }
  }, [disabled, activeEdit])

  // Initial auto-focus handling
  useEffect(() => {
    if (!autoFocus || disabled || autoFocusedRef.current) return
    autoFocusedRef.current = true
    if (mode === 'source') {
      sourceRef.current?.focus()
      return
    }
    const firstContent = fullBlocks.find((entry) => entry.block.kind !== 'blank')
    if (firstContent) {
      queueSelection(firstContent.block.raw.length)
      setActiveEdit({
        prefix: value.slice(0, firstContent.start),
        draft: firstContent.block.raw,
        suffix: value.slice(firstContent.end),
        kind: firstContent.block.kind,
        lastEmittedValue: value,
        isVirtualTrailing: false
      })
    } else {
      queueSelection(0)
      setActiveEdit({
        prefix: value,
        draft: '',
        suffix: '',
        kind: 'paragraph',
        lastEmittedValue: value,
        isVirtualTrailing: true
      })
    }
  }, [autoFocus, disabled, mode, fullBlocks, value, queueSelection])

  // Keep the active inline textarea focused and resized cleanly after edits / block transitions.
  useLayoutEffect(() => {
    if (mode !== 'live' || !activeEdit) return
    const el = activeTextareaRef.current
    if (!el) return
    if (pendingSelectionRef.current) {
      const { start, end } = pendingSelectionRef.current
      pendingSelectionRef.current = null
      el.focus()
      const clampedStart = Math.max(0, Math.min(start, el.value.length))
      const clampedEnd = Math.max(clampedStart, Math.min(end, el.value.length))
      el.setSelectionRange(clampedStart, clampedEnd)
    }
    resizeTextarea(el)
  }, [mode, activeEdit])

  const emitDraftChange = useCallback(
    (nextDraft: string, current: ActiveEdit, selection?: { start: number; end: number }) => {
      const nextValue = `${current.prefix}${nextDraft}${current.suffix}`
      if (selection) {
        queueSelection(selection.start, selection.end)
      }
      setActiveEdit({
        prefix: current.prefix,
        draft: nextDraft,
        suffix: current.suffix,
        kind: inferDraftKind(nextDraft),
        lastEmittedValue: nextValue,
        isVirtualTrailing: false
      })
      onChange(nextValue)
    },
    [onChange, queueSelection]
  )

  const handleActivateBlock = useCallback(
    (segment: 'full' | 'prefix' | 'suffix', start: number, end: number, raw: string) => {
      if (disabled) return
      const fullText = activeEdit ? getEffectiveText(activeEdit) : value
      let absoluteStart = start
      let absoluteEnd = end
      if (segment === 'suffix' && activeEdit) {
        const offset = activeEdit.prefix.length + activeEdit.draft.length
        absoluteStart = offset + start
        absoluteEnd = offset + end
      }
      const nextKind = inferDraftKind(raw)
      queueSelection(raw.length)
      setActiveEdit({
        prefix: fullText.slice(0, absoluteStart),
        draft: raw,
        suffix: fullText.slice(absoluteEnd),
        kind: nextKind,
        lastEmittedValue: fullText,
        isVirtualTrailing: false
      })
    },
    [activeEdit, disabled, queueSelection, value]
  )

  const handleToggleCheckbox = useCallback(
    (
      segment: 'full' | 'prefix' | 'suffix',
      start: number,
      end: number,
      raw: string,
      checkboxIndex: number
    ) => {
      if (disabled) return
      const toggled = toggleTaskCheckboxInBlock(raw, checkboxIndex)
      if (toggled === raw) return

      if (segment === 'full' || !activeEdit) {
        const nextValue = `${value.slice(0, start)}${toggled}${value.slice(end)}`
        onChange(nextValue)
        return
      }

      if (segment === 'prefix') {
        const nextPrefix = `${activeEdit.prefix.slice(0, start)}${toggled}${activeEdit.prefix.slice(end)}`
        const nextValue = activeEdit.isVirtualTrailing
          ? `${activeEdit.lastEmittedValue.slice(0, start)}${toggled}${activeEdit.lastEmittedValue.slice(end)}`
          : `${nextPrefix}${activeEdit.draft}${activeEdit.suffix}`
        setActiveEdit({
          ...activeEdit,
          prefix: nextPrefix,
          lastEmittedValue: nextValue
        })
        onChange(nextValue)
        return
      }

      const nextSuffix = `${activeEdit.suffix.slice(0, start)}${toggled}${activeEdit.suffix.slice(end)}`
      const nextValue = `${activeEdit.prefix}${activeEdit.draft}${nextSuffix}`
      setActiveEdit({
        ...activeEdit,
        suffix: nextSuffix,
        lastEmittedValue: nextValue
      })
      onChange(nextValue)
    },
    [activeEdit, disabled, onChange, value]
  )

  const handleTrailingCanvasClick = useCallback(() => {
    if (disabled) return
    const fullText = activeEdit ? getEffectiveText(activeEdit) : value
    if (activeEdit && activeEdit.isVirtualTrailing) {
      activeTextareaRef.current?.focus()
      return
    }
    if (fullText.length === 0) {
      queueSelection(0)
      setActiveEdit({
        prefix: '',
        draft: '',
        suffix: '',
        kind: 'paragraph',
        lastEmittedValue: '',
        isVirtualTrailing: true
      })
      return
    }

    const trailingPrefix = fullText.endsWith('\n\n')
      ? fullText
      : fullText.endsWith('\n')
        ? `${fullText}\n`
        : `${fullText}\n\n`

    queueSelection(0)
    setActiveEdit({
      prefix: trailingPrefix,
      draft: '',
      suffix: '',
      kind: 'paragraph',
      lastEmittedValue: fullText,
      isVirtualTrailing: true
    })
  }, [activeEdit, disabled, queueSelection, value])

  const handleActiveKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!activeEdit) return
      const el = e.currentTarget
      const selStart = el.selectionStart
      const selEnd = el.selectionEnd
      const draft = activeEdit.draft

      if (e.key === 'Escape') {
        e.preventDefault()
        setActiveEdit(null)
        return
      }

      const formatKind = getShortcutFormatKind(e)
      if (formatKind) {
        e.preventDefault()
        const formatted = applyInlineFormat(draft, selStart, selEnd, formatKind)
        emitDraftChange(formatted.value, activeEdit, {
          start: formatted.selectionStart,
          end: formatted.selectionEnd
        })
        return
      }

      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        const indented = applyIndentation(draft, selStart, selEnd, e.shiftKey)
        emitDraftChange(indented.value, activeEdit, {
          start: indented.selectionStart,
          end: indented.selectionEnd
        })
        return
      }

      // Double Enter inside a non-code-fence block splits into a new block below.
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selStart === selEnd &&
        !isOffsetInsideCodeFence(draft, selStart)
      ) {
        const before = draft.slice(0, selStart)
        if (before.endsWith('\n')) {
          const leftPart = before.slice(0, -1)
          if (leftPart.length > 0) {
            e.preventDefault()
            const rightPart = draft.slice(selEnd)
            const newPrefix = `${activeEdit.prefix}${leftPart}\n\n`
            const nextValue = `${newPrefix}${rightPart}${activeEdit.suffix}`
            queueSelection(0)
            setActiveEdit({
              prefix: newPrefix,
              draft: rightPart,
              suffix: activeEdit.suffix,
              kind: inferDraftKind(rightPart),
              lastEmittedValue: nextValue,
              isVirtualTrailing: false
            })
            onChange(nextValue)
            return
          }
        }
      }

      // ArrowUp on first line focuses the previous non-blank block at its end.
      if (
        e.key === 'ArrowUp' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selStart === selEnd &&
        !draft.slice(0, selStart).includes('\n')
      ) {
        const prev = [...prefixBlocks].reverse().find((entry) => entry.block.kind !== 'blank')
        if (!prev) return
        e.preventDefault()
        const fullText = getEffectiveText(activeEdit)
        const nextPrefix = fullText.slice(0, prev.start)
        const nextDraft = prev.block.raw
        const nextSuffix = fullText.slice(prev.end)
        queueSelection(nextDraft.length)
        setActiveEdit({
          prefix: nextPrefix,
          draft: nextDraft,
          suffix: nextSuffix,
          kind: prev.block.kind,
          lastEmittedValue: fullText,
          isVirtualTrailing: false
        })
        return
      }

      // ArrowDown on last line focuses the next non-blank block at its start.
      if (
        e.key === 'ArrowDown' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selStart === selEnd &&
        !draft.slice(selEnd).includes('\n')
      ) {
        const next = suffixBlocks.find((entry) => entry.block.kind !== 'blank')
        if (!next) return
        e.preventDefault()
        const fullText = getEffectiveText(activeEdit)
        const offset = activeEdit.prefix.length + draft.length
        const nextStart = offset + next.start
        const nextEnd = offset + next.end
        queueSelection(0)
        setActiveEdit({
          prefix: fullText.slice(0, nextStart),
          draft: next.block.raw,
          suffix: fullText.slice(nextEnd),
          kind: next.block.kind,
          lastEmittedValue: fullText,
          isVirtualTrailing: false
        })
        return
      }

      // Backspace at caret 0..0 merges with the previous non-blank block.
      if (
        e.key === 'Backspace' &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        selStart === 0 &&
        selEnd === 0
      ) {
        const prev = [...prefixBlocks].reverse().find((entry) => entry.block.kind !== 'blank')
        if (!prev) return
        e.preventDefault()
        const joinPoint = prev.block.raw.length
        const nextPrefix = activeEdit.prefix.slice(0, prev.start)
        const nextDraft = `${prev.block.raw}${draft}`
        const nextSuffix = activeEdit.suffix
        const nextValue = `${nextPrefix}${nextDraft}${nextSuffix}`
        queueSelection(joinPoint)
        setActiveEdit({
          prefix: nextPrefix,
          draft: nextDraft,
          suffix: nextSuffix,
          kind: inferDraftKind(nextDraft),
          lastEmittedValue: nextValue,
          isVirtualTrailing: false
        })
        onChange(nextValue)
      }
    },
    [activeEdit, emitDraftChange, onChange, prefixBlocks, queueSelection, suffixBlocks]
  )

  const handleActiveBlur = useCallback(
    (e: React.FocusEvent<HTMLTextAreaElement>) => {
      if (internalMouseDownRef.current) {
        internalMouseDownRef.current = false
        return
      }
      const nextTarget = e.relatedTarget
      if (nextTarget instanceof Node && rootRef.current?.contains(nextTarget)) {
        return
      }
      setActiveEdit(null)
      onBlur?.()
    },
    [onBlur]
  )

  const handleLiveMouseDown = useCallback(() => {
    internalMouseDownRef.current = true
    window.setTimeout(() => {
      internalMouseDownRef.current = false
    }, 0)
  }, [])

  const handleSourceKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const el = e.currentTarget
      const selStart = el.selectionStart
      const selEnd = el.selectionEnd
      const formatKind = getShortcutFormatKind(e)
      if (formatKind) {
        e.preventDefault()
        const formatted = applyInlineFormat(value, selStart, selEnd, formatKind)
        onChange(formatted.value)
        requestAnimationFrame(() => {
          sourceRef.current?.setSelectionRange(formatted.selectionStart, formatted.selectionEnd)
        })
        return
      }
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        const indented = applyIndentation(value, selStart, selEnd, e.shiftKey)
        onChange(indented.value)
        requestAnimationFrame(() => {
          sourceRef.current?.setSelectionRange(indented.selectionStart, indented.selectionEnd)
        })
      }
    },
    [onChange, value]
  )

  const renderPositionedList = (
    list: PositionedBlock[],
    segment: 'full' | 'prefix' | 'suffix'
  ): React.ReactNode => {
    const nodes: React.ReactNode[] = []
    for (let i = 0; i < list.length; i++) {
      const entry = list[i]
      if (entry.block.kind === 'blank') {
        const lineBreaks = countLineBreaks(entry.block.raw)
        const isLeading = i === 0 && segment !== 'suffix'
        if ((isLeading && lineBreaks >= 1) || lineBreaks >= 3) {
          nodes.push(
            <div
              key={`${segment}-spacer-${entry.start}`}
              className="notepad-md-spacer"
              aria-hidden="true"
            />
          )
        }
        continue
      }
      nodes.push(
        <PreviewBlock
          key={`${segment}-${entry.start}-${entry.block.kind}`}
          positioned={entry}
          segment={segment}
          disabled={disabled}
          onActivate={handleActivateBlock}
          onToggleCheckbox={handleToggleCheckbox}
          onOpenLink={onOpenLink}
        />
      )
    }
    return nodes
  }

  const rootClassName = [
    'notepad-md-editor',
    mode === 'source' ? 'notepad-md-editor--source' : 'notepad-md-editor--live',
    disabled ? 'notepad-md-editor--disabled' : ''
  ]
    .filter(Boolean)
    .join(' ')

  if (mode === 'source') {
    return (
      <div ref={rootRef} className={rootClassName}>
        <textarea
          ref={sourceRef}
          className="notepad-md-source"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleSourceKeyDown}
          onBlur={onBlur}
          placeholder={placeholder}
          disabled={disabled}
          aria-label={ariaLabel}
          spellCheck={true}
        />
      </div>
    )
  }

  const isEmpty = value.length === 0 && !activeEdit

  return (
    <div ref={rootRef} className={rootClassName}>
      <div className="notepad-md-live" aria-label={ariaLabel} onMouseDown={handleLiveMouseDown}>
        {activeEdit ? (
          <>
            {renderPositionedList(prefixBlocks, 'prefix')}
            <div
              className={`notepad-md-block notepad-md-block--active notepad-md-block--${activeEdit.kind}${
                activeEdit.draft.length === 0 ? ' notepad-md-block--empty' : ''
              }`}
              data-block-kind={activeEdit.kind}
            >
              <textarea
                ref={activeTextareaRef}
                className="notepad-md-textarea"
                value={activeEdit.draft}
                rows={Math.max(1, activeEdit.draft.split('\n').length)}
                onChange={(e) => emitDraftChange(e.target.value, activeEdit)}
                onKeyDown={handleActiveKeyDown}
                onBlur={handleActiveBlur}
                placeholder={activeEdit.prefix.length === 0 && activeEdit.suffix.length === 0 ? placeholder : undefined}
                disabled={disabled}
                aria-label={`${ariaLabel} active block`}
                spellCheck={true}
              />
            </div>
            {renderPositionedList(suffixBlocks, 'suffix')}
          </>
        ) : (
          <>
            {isEmpty && placeholder && (
              <div
                className="notepad-md-placeholder"
                onClick={handleTrailingCanvasClick}
              >
                {placeholder}
              </div>
            )}
            {renderPositionedList(fullBlocks, 'full')}
          </>
        )}
        <div
          className="notepad-md-trailing-canvas"
          onClick={handleTrailingCanvasClick}
          aria-hidden="true"
        />
      </div>
    </div>
  )
}
