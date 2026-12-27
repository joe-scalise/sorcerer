// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../components/TerminalView', () => ({ disposeTerminal: vi.fn() }))

const STORAGE_KEY = 'sorcerer-ui-store'

async function loadFreshStore() {
  vi.resetModules()
  return await import('../useUIStore')
}

describe('useUIStore Spotlight defaults, clamping, and migration', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('defaults Spotlight on with 1.6px blur and sidebars excluded', async () => {
    const { useUIStore, SPOTLIGHT_BLUR_DEFAULT } = await loadFreshStore()
    const state = useUIStore.getState()
    expect(SPOTLIGHT_BLUR_DEFAULT).toBe(1.6)
    expect(state.spotlightMode).toBe(true)
    expect(state.spotlightBlur).toBe(1.6)
    expect(state.spotlightIncludeSidebars).toBe(false)
  })

  it('clamps spotlight blur to 0..6 rounded to 1 decimal place and falls back on non-finite values', async () => {
    const { clampSpotlightBlur, SPOTLIGHT_BLUR_DEFAULT, SPOTLIGHT_BLUR_MIN, SPOTLIGHT_BLUR_MAX, useUIStore } = await loadFreshStore()

    expect(SPOTLIGHT_BLUR_MIN).toBe(0)
    expect(SPOTLIGHT_BLUR_MAX).toBe(6)
    expect(clampSpotlightBlur(-2)).toBe(0)
    expect(clampSpotlightBlur(0)).toBe(0)
    expect(clampSpotlightBlur(1.64)).toBe(1.6)
    expect(clampSpotlightBlur(1.66)).toBe(1.7)
    expect(clampSpotlightBlur(9.5)).toBe(6)
    expect(clampSpotlightBlur(Number.NaN)).toBe(SPOTLIGHT_BLUR_DEFAULT)
    expect(clampSpotlightBlur(Number.POSITIVE_INFINITY)).toBe(SPOTLIGHT_BLUR_DEFAULT)
    expect(clampSpotlightBlur(Number.NEGATIVE_INFINITY)).toBe(SPOTLIGHT_BLUR_DEFAULT)

    useUIStore.getState().setSpotlightBlur(12)
    expect(useUIStore.getState().spotlightBlur).toBe(6)
    useUIStore.getState().setSpotlightBlur(-1)
    expect(useUIStore.getState().spotlightBlur).toBe(0)
    useUIStore.getState().setSpotlightBlur(2.34)
    expect(useUIStore.getState().spotlightBlur).toBe(2.3)
    useUIStore.getState().setSpotlightBlur(Number.NaN)
    expect(useUIStore.getState().spotlightBlur).toBe(1.6)
  })

  it('migrates v0 persisted state to enable Spotlight defaults while preserving other fields', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          spotlightMode: false,
          sidebarWidth: 340,
          groupShadows: true,
          expandedProjects: ['proj-1']
        },
        version: 0
      })
    )

    const { useUIStore } = await loadFreshStore()
    await useUIStore.persist.rehydrate()
    const state = useUIStore.getState()

    expect(state.spotlightMode).toBe(true)
    expect(state.spotlightBlur).toBe(1.6)
    expect(state.spotlightIncludeSidebars).toBe(false)
    expect(state.sidebarWidth).toBe(340)
    expect(state.groupShadows).toBe(true)
    expect(state.expandedProjects.has('proj-1')).toBe(true)

    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)!)
    expect(saved.version).toBe(1)
    expect(saved.state.spotlightMode).toBe(true)
    expect(saved.state.spotlightBlur).toBe(1.6)
    expect(saved.state.spotlightIncludeSidebars).toBe(false)
  })

  it('preserves spotlightMode: false and custom Spotlight settings on v1 persisted state', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          spotlightMode: false,
          spotlightBlur: 3.4,
          spotlightIncludeSidebars: true,
          sidebarWidth: 300
        },
        version: 1
      })
    )

    const { useUIStore } = await loadFreshStore()
    await useUIStore.persist.rehydrate()
    const state = useUIStore.getState()

    expect(state.spotlightMode).toBe(false)
    expect(state.spotlightBlur).toBe(3.4)
    expect(state.spotlightIncludeSidebars).toBe(true)
    expect(state.sidebarWidth).toBe(300)
  })

  it('sanitizes out-of-range v1 spotlightBlur on rehydrate', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          spotlightMode: true,
          spotlightBlur: 99,
          spotlightIncludeSidebars: false
        },
        version: 1
      })
    )

    const { useUIStore } = await loadFreshStore()
    await useUIStore.persist.rehydrate()
    expect(useUIStore.getState().spotlightBlur).toBe(6)
  })
})
