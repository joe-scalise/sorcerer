// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  applyInlineFormat,
  isOffsetInsideCodeFence,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  toggleTaskCheckboxInBlock
} from '../markdownBlocks'
import { getCheckboxIndexInContainer, renderNotepadMarkdown } from '../renderNotepadMarkdown'

describe('markdownBlocks lossless round-trip', () => {
  const cases: Array<[string, string]> = [
    ['empty string', ''],
    ['single paragraph', 'Hello world'],
    ['leading and trailing blank lines', '\n\n# Heading\n\nBody text\n\n\n'],
    ['whitespace-only document', '   \n\t\n  '],
    ['CRLF line endings', '# Title\r\n\r\nLine 1\r\nLine 2\r\n'],
    ['multiple consecutive blank lines between blocks', 'First\n\n\n\nSecond'],
    ['heading followed directly by paragraph without blank line', '# Title\nBody right below'],
    [
      'fenced code block containing blank lines and markdown syntax',
      'Intro\n\n```ts\n# Not a heading\n\n- [ ] Not a task\n\nconst x = 1\n```\n\nOutro'
    ],
    [
      'tilde fenced code block containing backticks',
      '~~~md\n```js\nconsole.log(1)\n```\n\nStill code\n~~~'
    ],
    ['unclosed code fence to EOF', '```python\ndef hello():\n\n    return 1\n'],
    ['blockquote with lazy continuation and empty quote line', '> Line 1\n>\n> Line 2\nLazy line\n\nAfter'],
    ['GFM table', '| Name | Status |\n| --- | :---: |\n| Alpha | Done |\n| Beta | WIP |\n\nNotes'],
    ['ordered and unordered task lists', '- [ ] One\n- [x] Two\n\n* [ ] Star\n\n1. [ ] Num\n2. [X] Done'],
    ['horizontal rules mixed with paragraphs', 'Above\n\n---\n\n***\n\n___\n\nBelow'],
    ['setext heading', 'My Title\n========\n\nParagraph'],
    ['nested list with indented continuation', '- Parent\n  - Child\n\n  Continued paragraph\n\nAfter'],
    ['mixed complex document', '\n# Note\n\nParagraph with **bold** and `code`.\n\n> Quote\n\n```js\n\nfoo()\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- [ ] Task\n---\n']
  ]

  it.each(cases)('round-trips %s losslessly', (_name, input) => {
    const blocks = parseMarkdownBlocks(input)
    expect(serializeMarkdownBlocks(blocks)).toBe(input)
  })

  it('classifies block kinds accurately', () => {
    const doc = [
      '# Title',
      '',
      'A paragraph',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '> A quote',
      '',
      '- [ ] Item 1',
      '- [x] Item 2',
      '',
      '| Col | Val |',
      '| --- | --- |',
      '| x | 1 |',
      '',
      '---'
    ].join('\n')

    const nonBlank = parseMarkdownBlocks(doc).filter((block) => block.kind !== 'blank')
    expect(nonBlank.map((block) => block.kind)).toEqual([
      'heading',
      'paragraph',
      'code',
      'blockquote',
      'list',
      'table',
      'hr'
    ])
    expect(nonBlank[2].raw).toContain('const a = 1\n\nconst b = 2')
  })

  it('detects whether an offset is inside a code fence', () => {
    const doc = 'Before\n```js\nconst x = 1\n```\nAfter'
    expect(isOffsetInsideCodeFence(doc, 2)).toBe(false)
    expect(isOffsetInsideCodeFence(doc, doc.indexOf('const x'))).toBe(true)
    expect(isOffsetInsideCodeFence(doc, doc.indexOf('After'))).toBe(false)

    const unclosed = '```md\nLine 1\n\nLine 2'
    expect(isOffsetInsideCodeFence(unclosed, unclosed.length)).toBe(true)
  })
})

describe('toggleTaskCheckboxInBlock', () => {
  it('toggles the Nth checkbox for -, *, +, and ordered markers without touching surrounding text', () => {
    const raw = '- [ ] First\n* [x] Second\n1. [ ] Third\n  - [X] Nested\nRegular line [ ] not a task'

    expect(toggleTaskCheckboxInBlock(raw, 0)).toBe(
      '- [x] First\n* [x] Second\n1. [ ] Third\n  - [X] Nested\nRegular line [ ] not a task'
    )
    expect(toggleTaskCheckboxInBlock(raw, 1)).toBe(
      '- [ ] First\n* [ ] Second\n1. [ ] Third\n  - [X] Nested\nRegular line [ ] not a task'
    )
    expect(toggleTaskCheckboxInBlock(raw, 2)).toBe(
      '- [ ] First\n* [x] Second\n1. [x] Third\n  - [X] Nested\nRegular line [ ] not a task'
    )
    expect(toggleTaskCheckboxInBlock(raw, 3)).toBe(
      '- [ ] First\n* [x] Second\n1. [ ] Third\n  - [ ] Nested\nRegular line [ ] not a task'
    )
  })

  it('ignores checkboxes inside fenced code blocks and out-of-range indices', () => {
    const raw = '```md\n- [ ] fake\n```\n- [ ] real'
    expect(toggleTaskCheckboxInBlock(raw, 0)).toBe('```md\n- [ ] fake\n```\n- [x] real')
    expect(toggleTaskCheckboxInBlock(raw, 1)).toBe(raw)
    expect(toggleTaskCheckboxInBlock(raw, -1)).toBe(raw)
  })

  it('preserves CRLF endings when toggling', () => {
    expect(toggleTaskCheckboxInBlock('- [ ] A\r\n- [ ] B', 1)).toBe('- [ ] A\r\n- [x] B')
  })
})

describe('applyInlineFormat', () => {
  it('wraps and unwraps bold, italic, and inline code', () => {
    const bold = applyInlineFormat('hello world', 6, 11, 'bold')
    expect(bold).toEqual({ value: 'hello **world**', selectionStart: 8, selectionEnd: 13 })
    expect(applyInlineFormat(bold.value, bold.selectionStart, bold.selectionEnd, 'bold')).toEqual({
      value: 'hello world',
      selectionStart: 6,
      selectionEnd: 11
    })

    const italic = applyInlineFormat('hello world', 0, 5, 'italic')
    expect(italic).toEqual({ value: '*hello* world', selectionStart: 1, selectionEnd: 6 })
    expect(applyInlineFormat(italic.value, italic.selectionStart, italic.selectionEnd, 'italic')).toEqual({
      value: 'hello world',
      selectionStart: 0,
      selectionEnd: 5
    })

    const code = applyInlineFormat('run test now', 4, 8, 'code')
    expect(code).toEqual({ value: 'run `test` now', selectionStart: 5, selectionEnd: 9 })
    expect(applyInlineFormat(code.value, code.selectionStart, code.selectionEnd, 'code')).toEqual({
      value: 'run test now',
      selectionStart: 4,
      selectionEnd: 8
    })
  })

  it('inserts empty markers at collapsed cursor and handles italic inside bold', () => {
    expect(applyInlineFormat('abc', 1, 1, 'bold')).toEqual({
      value: 'a****bc',
      selectionStart: 3,
      selectionEnd: 3
    })
    const unwrapItalicInsideBold = applyInlineFormat('***word***', 3, 7, 'italic')
    expect(unwrapItalicInsideBold).toEqual({
      value: '**word**',
      selectionStart: 2,
      selectionEnd: 6
    })
  })

  it('formats links for text, URLs, and collapsed cursors', () => {
    expect(applyInlineFormat('read docs', 5, 9, 'link')).toEqual({
      value: 'read [docs](https://)',
      selectionStart: 12,
      selectionEnd: 20
    })
    expect(applyInlineFormat('https://example.com', 0, 19, 'link')).toEqual({
      value: '[](https://example.com)',
      selectionStart: 1,
      selectionEnd: 1
    })
    expect(applyInlineFormat('see ', 4, 4, 'link')).toEqual({
      value: 'see [](https://)',
      selectionStart: 5,
      selectionEnd: 5
    })
  })
})

describe('renderNotepadMarkdown sanitization and task lists', () => {
  it('renders GFM task checkboxes as interactive inputs without disabled attribute', () => {
    const html = renderNotepadMarkdown('- [ ] Todo\n- [x] Done\nLine 1\nLine 2')
    const container = document.createElement('div')
    container.innerHTML = html
    const checkboxes = container.querySelectorAll('input[type="checkbox"]')
    expect(checkboxes).toHaveLength(2)
    expect(checkboxes[0].hasAttribute('disabled')).toBe(false)
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(false)
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(true)
    expect(getCheckboxIndexInContainer(container, checkboxes[1] as HTMLInputElement)).toBe(1)
    expect(html).toContain('<br>')
  })

  it('strips unsafe tags, non-checkbox inputs, data attributes, and unsafe URLs', () => {
    const html = renderNotepadMarkdown(
      '<script>alert(1)</script><input type="text" value="pw"><input type="password"><input type="radio"><input><img src="x" onerror="alert(1)"><p data-evil="1" aria-label="spoof" class="ui-btn" style="color:red">Safe</p><a href="javascript:alert(1)">Bad</a><a href="https://sorcerer.sh">Good</a>'
    )
    const container = document.createElement('div')
    container.innerHTML = html
    expect(container.querySelector('script, img, [data-evil], [aria-label], [style], .ui-btn')).toBeNull()
    expect(container.querySelectorAll('input')).toHaveLength(0)
    const links = container.querySelectorAll('a')
    expect(links[0].hasAttribute('href')).toBe(false)
    expect(links[1].getAttribute('href')).toBe('https://sorcerer.sh')
  })

  it('keeps language-* class only on code elements', () => {
    const html = renderNotepadMarkdown('```ts\nconst x = 1\n```\n<code class="bad-class">no</code>')
    const container = document.createElement('div')
    container.innerHTML = html
    const codes = container.querySelectorAll('code')
    expect(codes[0].className).toBe('language-ts')
    expect(codes[1].hasAttribute('class')).toBe(false)
  })
})
