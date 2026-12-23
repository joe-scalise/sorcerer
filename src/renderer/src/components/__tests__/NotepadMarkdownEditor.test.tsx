// @vitest-environment jsdom
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotepadMarkdownEditor, type NotepadMarkdownEditorProps } from '../NotepadMarkdownEditor'

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

interface HarnessOptions extends Omit<NotepadMarkdownEditorProps, 'value' | 'onChange'> {
  initialValue: string
  onChangeSpy?: (next: string) => void
}

function renderHarness({ initialValue, onChangeSpy, ...props }: HarnessOptions) {
  let latestValue = initialValue
  let setExternalMode: ((mode: 'live' | 'source') => void) | null = null

  const Wrapper: React.FC = () => {
    const [val, setVal] = useState(initialValue)
    const [mode, setMode] = useState<'live' | 'source'>(props.mode ?? 'live')
    setExternalMode = setMode
    latestValue = val
    return (
      <NotepadMarkdownEditor
        {...props}
        mode={mode}
        value={val}
        onChange={(next) => {
          latestValue = next
          onChangeSpy?.(next)
          setVal(next)
        }}
      />
    )
  }

  act(() => {
    root.render(<Wrapper />)
  })

  return {
    getValue: () => latestValue,
    setMode: (nextMode: 'live' | 'source') => act(() => setExternalMode?.(nextMode))
  }
}

function getPreviewBlocks(): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>('.notepad-md-block--preview')]
}

function getActiveTextarea(): HTMLTextAreaElement | null {
  return host.querySelector<HTMLTextAreaElement>('.notepad-md-textarea')
}

function setTextareaValue(el: HTMLTextAreaElement, value: string, caret = value.length) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
    el.setSelectionRange(caret, caret)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function pressKey(
  el: HTMLElement,
  key: string,
  init: KeyboardEventInit = {}
) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  })
}

describe('NotepadMarkdownEditor', () => {
  it('renders headings, bold text, inline code, and lists live when inactive', () => {
    renderHarness({
      initialValue: '# Heading\n\nSome **bold** and `code`\n\n- First\n- Second'
    })

    expect(getActiveTextarea()).toBeNull()
    expect(host.querySelector('h1')?.textContent).toBe('Heading')
    expect(host.querySelector('strong')?.textContent).toBe('bold')
    expect(host.querySelector('code')?.textContent).toBe('code')
    expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['First', 'Second'])
  })

  it('opens the clicked block for editing and returns to live preview on blur', () => {
    const onBlur = vi.fn()
    const harness = renderHarness({
      initialValue: '# Title\n\nBody text',
      onBlur
    })

    act(() => {
      getPreviewBlocks()[0].click()
    })

    const textarea = getActiveTextarea()
    expect(textarea).not.toBeNull()
    expect(textarea!.value).toBe('# Title')
    expect(document.activeElement).toBe(textarea)

    setTextareaValue(textarea!, '# Updated Title')
    expect(harness.getValue()).toBe('# Updated Title\n\nBody text')

    act(() => {
      textarea!.blur()
    })
    expect(getActiveTextarea()).toBeNull()
    expect(host.querySelector('h1')?.textContent).toBe('Updated Title')
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it('toggles task checkboxes directly without entering edit mode', () => {
    const onChangeSpy = vi.fn()
    const harness = renderHarness({
      initialValue: '- [ ] First\n- [x] Second',
      onChangeSpy
    })

    const checkboxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)

    act(() => {
      checkboxes[0].click()
    })
    expect(getActiveTextarea()).toBeNull()
    expect(harness.getValue()).toBe('- [x] First\n- [x] Second')

    act(() => {
      host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click()
    })
    expect(harness.getValue()).toBe('- [x] First\n- [ ] Second')
    expect(onChangeSpy).toHaveBeenCalledTimes(2)
  })

  it('opens safe links via onOpenLink without activating block editing', () => {
    const onOpenLink = vi.fn()
    renderHarness({
      initialValue: 'Check [Sorcerer](https://sorcerer.sh)',
      onOpenLink
    })

    const link = host.querySelector<HTMLAnchorElement>('a')!
    act(() => {
      link.click()
    })

    expect(onOpenLink).toHaveBeenCalledWith('https://sorcerer.sh')
    expect(getActiveTextarea()).toBeNull()
  })

  it('navigates between blocks with ArrowUp and ArrowDown and exits on Escape', () => {
    renderHarness({
      initialValue: '# First\n\nSecond\n\nThird'
    })

    act(() => {
      getPreviewBlocks()[1].click()
    })
    let textarea = getActiveTextarea()!
    expect(textarea.value).toBe('Second')

    act(() => textarea.setSelectionRange(0, 0))
    pressKey(textarea, 'ArrowUp')
    textarea = getActiveTextarea()!
    expect(textarea.value).toBe('# First')
    expect(textarea.selectionStart).toBe('# First'.length)

    pressKey(textarea, 'ArrowDown')
    textarea = getActiveTextarea()!
    expect(textarea.value).toBe('Second')
    expect(textarea.selectionStart).toBe(0)

    pressKey(textarea, 'Escape')
    expect(getActiveTextarea()).toBeNull()
  })

  it('splits into a new block on double Enter and keeps the finished block rendered live', () => {
    const harness = renderHarness({
      initialValue: '# Title'
    })

    act(() => {
      getPreviewBlocks()[0].click()
    })
    let textarea = getActiveTextarea()!
    // First Enter produces trailing newline inside the active block draft.
    setTextareaValue(textarea, '# Title\n', '# Title\n'.length)
    // Second Enter splits into a new block below.
    pressKey(textarea, 'Enter')

    textarea = getActiveTextarea()!
    expect(textarea.value).toBe('')
    expect(host.querySelector('h1')?.textContent).toBe('Title')
    expect(harness.getValue()).toBe('# Title\n\n')

    setTextareaValue(textarea, 'New paragraph')
    expect(harness.getValue()).toBe('# Title\n\nNew paragraph')
  })

  it('merges with the previous block on Backspace at selection 0..0', () => {
    const harness = renderHarness({
      initialValue: 'Hello\n\nWorld'
    })

    act(() => {
      getPreviewBlocks()[1].click()
    })
    let textarea = getActiveTextarea()!
    expect(textarea.value).toBe('World')

    act(() => textarea.setSelectionRange(0, 0))
    pressKey(textarea, 'Backspace')

    textarea = getActiveTextarea()!
    expect(textarea.value).toBe('HelloWorld')
    expect(textarea.selectionStart).toBe('Hello'.length)
    expect(harness.getValue()).toBe('HelloWorld')
  })

  it('supports formatting shortcuts in live mode and toggles cleanly to source mode', () => {
    const harness = renderHarness({
      initialValue: 'hello world'
    })

    act(() => {
      getPreviewBlocks()[0].click()
    })
    const liveTextarea = getActiveTextarea()!
    act(() => liveTextarea.setSelectionRange(6, 11))
    pressKey(liveTextarea, 'b', { ctrlKey: true })
    expect(harness.getValue()).toBe('hello **world**')

    harness.setMode('source')
    const sourceTextarea = host.querySelector<HTMLTextAreaElement>('.notepad-md-source')!
    expect(sourceTextarea).not.toBeNull()
    expect(sourceTextarea.value).toBe('hello **world**')
    expect(getPreviewBlocks()).toHaveLength(0)

    act(() => sourceTextarea.setSelectionRange(0, 5))
    pressKey(sourceTextarea, 'i', { ctrlKey: true })
    expect(harness.getValue()).toBe('*hello* **world**')
  })

  it('creates a trailing block when clicking the empty canvas below the last block', () => {
    const harness = renderHarness({
      initialValue: 'First block'
    })

    const canvas = host.querySelector<HTMLElement>('.notepad-md-trailing-canvas')!
    act(() => {
      canvas.click()
    })

    const textarea = getActiveTextarea()!
    expect(textarea).not.toBeNull()
    expect(textarea.value).toBe('')
    // Clicking without typing should not dirty the note with trailing blank lines.
    expect(harness.getValue()).toBe('First block')

    setTextareaValue(textarea, 'Second block')
    expect(harness.getValue()).toBe('First block\n\nSecond block')
  })
})
