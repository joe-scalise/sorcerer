// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissBootSplash } from '../bootSplash'

function stubReducedMotion(matches: boolean) {
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })))
}

function appendSplash() {
  const splash = document.createElement('div')
  splash.id = 'boot-splash'
  document.body.appendChild(splash)
  return splash
}

beforeEach(() => {
  vi.useFakeTimers()
  document.getElementById('boot-splash')?.remove()
  delete window.__sorcererStopBootSplash
  stubReducedMotion(false)
})

afterEach(() => {
  document.getElementById('boot-splash')?.remove()
  delete window.__sorcererStopBootSplash
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('dismissBootSplash', () => {
  it('calls and clears window.__sorcererStopBootSplash, fades out, and removes on transitionend', () => {
    const stop = vi.fn()
    window.__sorcererStopBootSplash = stop
    const splash = appendSplash()

    dismissBootSplash()

    expect(stop).toHaveBeenCalledOnce()
    expect(window.__sorcererStopBootSplash).toBeUndefined()
    expect(splash.style.pointerEvents).toBe('none')
    expect(splash.style.opacity).toBe('0')
    expect(document.getElementById('boot-splash')).toBe(splash)

    // Repeated call while fading is a safe no-op.
    dismissBootSplash()
    expect(document.getElementById('boot-splash')).toBe(splash)

    splash.dispatchEvent(new Event('transitionend'))
    expect(document.getElementById('boot-splash')).toBeNull()
  })

  it('removes the splash element via fallback timer if transitionend never fires', () => {
    appendSplash()

    dismissBootSplash()
    expect(document.getElementById('boot-splash')).not.toBeNull()

    vi.advanceTimersByTime(220)
    expect(document.getElementById('boot-splash')).toBeNull()
  })

  it('removes immediately when prefers-reduced-motion is enabled', () => {
    stubReducedMotion(true)
    const stop = vi.fn()
    window.__sorcererStopBootSplash = stop
    appendSplash()

    dismissBootSplash()

    expect(stop).toHaveBeenCalledOnce()
    expect(window.__sorcererStopBootSplash).toBeUndefined()
    expect(document.getElementById('boot-splash')).toBeNull()
  })

  it('is a safe no-op when #boot-splash is absent', () => {
    const stop = vi.fn()
    window.__sorcererStopBootSplash = stop

    expect(() => dismissBootSplash()).not.toThrow()
    expect(stop).toHaveBeenCalledOnce()
    expect(window.__sorcererStopBootSplash).toBeUndefined()

    expect(() => dismissBootSplash()).not.toThrow()
  })
})
