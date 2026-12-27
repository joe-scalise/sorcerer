declare global {
  interface Window {
    __sorcererStopBootSplash?: () => void
  }
}

const FADE_FALLBACK_MS = 220

export function dismissBootSplash(): void {
  if (typeof window !== 'undefined') {
    window.__sorcererStopBootSplash?.()
    delete window.__sorcererStopBootSplash
  }

  if (typeof document === 'undefined') return
  const splash = document.getElementById('boot-splash')
  if (!splash || splash.dataset.dismissing === 'true') return
  splash.dataset.dismissing = 'true'

  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (prefersReducedMotion) {
    splash.remove()
    return
  }

  splash.style.pointerEvents = 'none'
  splash.style.opacity = '0'

  let removed = false
  const remove = () => {
    if (removed) return
    removed = true
    window.clearTimeout(timeoutId)
    splash.removeEventListener('transitionend', remove)
    splash.remove()
  }

  const timeoutId = window.setTimeout(remove, FADE_FALLBACK_MS)
  splash.addEventListener('transitionend', remove, { once: true })
}
