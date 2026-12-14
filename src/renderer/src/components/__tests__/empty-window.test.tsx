// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { EmptyWindow, boltFrame } from '../EmptyWindow'
import { readAnimationSettings } from '../../hooks/useAnimationSettings'
import { useProjectStore } from '../../stores/useProjectStore'
import { useUIStore } from '../../stores/useUIStore'
import { playAmbientMotion } from '../../utils/ambientMotion'

vi.mock('../TerminalView', () => ({ disposeTerminal: vi.fn() }))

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
