// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AsciiBolt, EmptyWindow, boltFrame } from '../EmptyWindow'
import { EmptyPanelPlaceholder } from '../MainContent'
import { readAnimationSettings } from '../../hooks/useAnimationSettings'
import { useProjectStore } from '../../stores/useProjectStore'
import { useUIStore } from '../../stores/useUIStore'
import { playAmbientMotion } from '../../utils/ambientMotion'

const animState = vi.hoisted(() => ({ emptyAnimation: 'ascii' as 'ascii' | 'particles' | 'off' }))
vi.mock('../../hooks/useAnimationSettings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useAnimationSettings')>()
  return {
    ...actual,
    useAnimationSettings: () => ({
      emptyAnimation: animState.emptyAnimation,
      particlesEnabled: false,
      particleIntensity: 0.5
    })
  }
})
vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn(), TerminalView: () => null, focusTerminal: vi.fn() }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('defaults to ASCII, respects old opt-outs and lets titlebar and empty effects differ', () => {
  expect(readAnimationSettings(undefined, undefined, undefined)).toEqual({
    emptyAnimation: 'ascii', particlesEnabled: true, particleIntensity: 0.5
  })
  expect(readAnimationSettings(undefined, 'false', 'NaN')).toEqual({
    emptyAnimation: 'off', particlesEnabled: false, particleIntensity: 0.5
  })
  expect(readAnimationSettings('particles', 'false', '1.5')).toEqual({
    emptyAnimation: 'particles', particlesEnabled: false, particleIntensity: 1
  })
  expect(readAnimationSettings('off', 'true', '0.2').emptyAnimation).toBe('off')
})

it('animates glyphs within the bounds of a fixed lightning silhouette', () => {
  const first = boltFrame(0)
  const second = boltFrame(1)
  expect(first).not.toEqual(second)
  expect(first.replace(/\S/g, '#')).toEqual(second.replace(/\S/g, '#'))
  const lines = first.split('\n')
  expect(lines.every(line => line.length === lines[0].length)).toBe(true)
  const occupied = lines.filter(line => line.trim())
  expect(occupied.length).toBeGreaterThan(24)
  expect(occupied[0].search(/\S/)).toBeGreaterThan(occupied[occupied.length - 1].search(/\S/))
})

it('stops scheduling hidden and reduced-motion frames, resumes once and cleans up', () => {
  vi.useFakeTimers()
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const motion = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => motion)
  const paint = vi.fn()
  const loop = playAmbientMotion(10, paint)
  try {
    vi.advanceTimersByTime(1000)
    expect(paint).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    motion.matches = false
    motion.dispatchEvent(new Event('change'))
    vi.advanceTimersByTime(250)
    expect(paint).toHaveBeenCalledTimes(4)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(2000)
    expect(paint).toHaveBeenCalledTimes(4)
    expect(vi.getTimerCount()).toBe(0)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    loop.refresh()
    expect(vi.getTimerCount()).toBe(1)
  } finally {
    loop.stop()
  }
  motion.dispatchEvent(new Event('change'))
  expect(vi.getTimerCount()).toBe(0)
})

it('retains useful shortcuts when all motion is disabled, including before the first project', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  useProjectStore.setState({ projects: [] })
  const host = document.createElement('div')
  const root = createRoot(host)
  const click = (index: number) => act(() => host.querySelectorAll('button')[index].click())
  try {
    act(() => root.render(<EmptyWindow animation="off" />))
    expect(host.querySelector('canvas,pre')).toBeNull()
    click(0)
    expect(useUIStore.getState().activeDialog).toBe('add-project')
    act(() => useProjectStore.setState({ projects: [{ id: 'p', path: '/p', name: 'P' }] }))
    click(0)
    expect(useUIStore.getState().activeDialog).toBe('new-session')
    click(1)
    expect(useUIStore.getState().searchOpen).toBe(true)
  } finally {
    act(() => root.unmount())
    useUIStore.setState(useUIStore.getInitialState())
    useProjectStore.setState(useProjectStore.getInitialState())
  }
})

it('pauses and resumes playAmbientMotion silently across visibility and motion changes', () => {
  vi.useFakeTimers()
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  const motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => motion)
  const paint = vi.fn()
  const loop = playAmbientMotion(10, paint)
  try {
    expect(paint).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(300)
    const callsBeforePause = paint.mock.calls.length
    const elapsedBeforePause = paint.mock.calls.at(-1)![0] as number
    expect(callsBeforePause).toBeGreaterThan(1)

    loop.pause()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(1000)
    expect(paint).toHaveBeenCalledTimes(callsBeforePause)

    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    motion.matches = true
    motion.dispatchEvent(new Event('change'))
    motion.matches = false
    motion.dispatchEvent(new Event('change'))
    loop.refresh()
    expect(vi.getTimerCount()).toBe(0)
    expect(paint).toHaveBeenCalledTimes(callsBeforePause)

    loop.resume()
    expect(paint).toHaveBeenCalledTimes(callsBeforePause + 1)
    const elapsedAfterResume = paint.mock.calls.at(-1)![0] as number
    expect(elapsedAfterResume).toBeGreaterThanOrEqual(elapsedBeforePause)
    expect(elapsedAfterResume - elapsedBeforePause).toBeLessThan(0.05)
    expect(vi.getTimerCount()).toBe(1)
  } finally {
    loop.stop()
  }
})

it('toggles AsciiBolt pause state on click, Enter, and Space without stopping propagation', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  const motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => motion)

  const host = document.createElement('div')
  const parentClick = vi.fn()
  host.addEventListener('click', parentClick)
  const root = createRoot(host)
  try {
    act(() => root.render(<AsciiBolt className="ascii-bolt--panel" />))
    const bolt = host.querySelector<HTMLPreElement>('pre.ascii-bolt')!
    expect(bolt.classList.contains('ascii-bolt--panel')).toBe(true)
    expect(bolt.getAttribute('role')).toBe('button')
    expect(bolt.getAttribute('aria-pressed')).toBe('false')
    expect(bolt.getAttribute('aria-label')).toBe('Pause ASCII animation')

    act(() => vi.advanceTimersByTime(400))
    const frozenFrame = bolt.textContent

    // Click pauses and allows event to bubble so parent panel still receives focus click.
    act(() => bolt.click())
    expect(parentClick).toHaveBeenCalledTimes(1)
    expect(bolt.getAttribute('aria-pressed')).toBe('true')
    expect(bolt.getAttribute('aria-label')).toBe('Resume ASCII animation')
    act(() => vi.advanceTimersByTime(800))
    expect(bolt.textContent).toBe(frozenFrame)

    // Enter resumes animating.
    act(() => {
      bolt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(bolt.getAttribute('aria-pressed')).toBe('false')
    act(() => vi.advanceTimersByTime(500))
    expect(bolt.textContent).not.toBe(frozenFrame)

    // Space pauses again.
    act(() => {
      bolt.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(bolt.getAttribute('aria-pressed')).toBe('true')
    const secondFrozen = bolt.textContent
    act(() => vi.advanceTimersByTime(600))
    expect(bolt.textContent).toBe(secondFrozen)
  } finally {
    act(() => root.unmount())
  }
})

it('renders AsciiBolt or static mark inside EmptyPanelPlaceholder based on emptyAnimation', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => motion)

  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    animState.emptyAnimation = 'ascii'
    act(() => root.render(<EmptyPanelPlaceholder />))
    expect(host.querySelector('.terminal-placeholder--empty')).toBeTruthy()
    expect(host.querySelector('pre.ascii-bolt.ascii-bolt--panel')).toBeTruthy()
    expect(host.querySelector('.empty-mark')).toBeNull()
    expect(host.textContent).toContain('Click or drag a session from the sidebar to open it here')

    animState.emptyAnimation = 'off'
    act(() => root.render(<EmptyPanelPlaceholder />))
    expect(host.querySelector('pre.ascii-bolt')).toBeNull()
    expect(host.querySelector('.empty-mark.empty-mark--panel')).toBeTruthy()
    expect(host.textContent).toContain('Click or drag a session from the sidebar to open it here')
  } finally {
    animState.emptyAnimation = 'ascii'
    act(() => root.unmount())
  }
})
