import DOMPurify from 'dompurify'
import { Marked } from 'marked'

const notepadMarked = new Marked({
  async: false,
  breaks: true,
  gfm: true
})

const ALLOWED_TAGS = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'em',
  'del',
  'blockquote',
  'pre',
  'code',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
  'input'
]

const ALLOWED_ATTR = ['href', 'title', 'start', 'colspan', 'rowspan', 'class', 'type', 'checked']
const SAFE_CODE_LANG_CLASS_RE = /^language-[a-zA-Z0-9_+-]+$/
const SAFE_HREF_RE = /^https?:\/\//i

function sanitizeNotepadHtml(rawHtml: string): string {
  const onElement = (node: Node): void => {
    if (node.nodeType === 1 && (node as Element).tagName === 'INPUT') {
      const type = (node as Element).getAttribute('type')?.toLowerCase()
      if (type !== 'checkbox') {
        node.parentNode?.removeChild(node)
      }
    }
  }

  const onAttribute = (node: Element, data: { attrName: string; attrValue: string; keepAttr: boolean }): void => {
    const name = data.attrName.toLowerCase()
    if (name === 'class') {
      if (node.tagName !== 'CODE' || !SAFE_CODE_LANG_CLASS_RE.test(data.attrValue.trim())) {
        data.keepAttr = false
      }
      return
    }
    if (node.tagName === 'INPUT') {
      if (name === 'type') {
        if (data.attrValue.toLowerCase() !== 'checkbox') {
          data.keepAttr = false
        }
        return
      }
      if (name === 'checked') {
        return
      }
      data.keepAttr = false
      return
    }
    if (name === 'type' || name === 'checked') {
      data.keepAttr = false
    }
  }

  DOMPurify.addHook('uponSanitizeElement', onElement)
  DOMPurify.addHook('uponSanitizeAttribute', onAttribute)
  try {
    return DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      ADD_URI_SAFE_ATTR: ['type'],
      ALLOWED_URI_REGEXP: SAFE_HREF_RE,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false
    })
  } finally {
    DOMPurify.removeHook('uponSanitizeElement')
    DOMPurify.removeHook('uponSanitizeAttribute')
  }
}

/**
 * Render trusted/local Notepad Markdown with GFM task lists and line breaks,
 * sanitized strictly with DOMPurify. `<input>` is restricted to interactive
 * checkboxes only (`disabled` is stripped so checkboxes can be toggled directly).
 */
export function renderNotepadMarkdown(markdown: string): string {
  const rawHtml = notepadMarked.parse(markdown, { async: false }) as string
  return sanitizeNotepadHtml(rawHtml)
}

/**
 * Return the deterministic 0-based index of a checkbox within a rendered block container,
 * matching the ordering used by `toggleTaskCheckboxInBlock`.
 */
export function getCheckboxIndexInContainer(container: Element, checkbox: HTMLInputElement): number {
  const checkboxes = container.querySelectorAll('input[type="checkbox"]')
  for (let i = 0; i < checkboxes.length; i++) {
    if (checkboxes[i] === checkbox) return i
  }
  return -1
}

/**
 * Validate whether a link target is a safe external HTTP(S) URL.
 */
export function isSafeNotepadHref(href: string): boolean {
  return SAFE_HREF_RE.test(href)
}
