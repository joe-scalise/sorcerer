import { expect, it, vi } from 'vitest'
import { CodexLiveIdentityCapture } from '../codex-live-identity'

const threadId = 'c1a2a3a4-b2b2-cccc-dddd-123456789abc'

it('captures a split thread ID once through a burst of output', async () => {
  const validate = vi.fn(async () => true)
  const persist = vi.fn()
  const capture = new CodexLiveIdentityCapture(validate, persist, () => {})
  capture.append('Session ID: ' + threadId.slice(0, 22))
  capture.append(threadId.slice(22))
  for (let i = 0; i < 200; i++) capture.append('output without a thread ID\n')
  await Promise.resolve()
  capture.append('\nnormal output\n')
  expect(validate).toHaveBeenCalledTimes(1)
  expect(persist.mock.calls).toEqual([[threadId]])
})

it('discards obsolete validation results when a run ends or prints a newer ID', async () => {
  const persist = vi.fn()
  const capture = new CodexLiveIdentityCapture(async () => true, persist, () => {})
  const newer = 'd2a2a3a4-b2b2-cccc-dddd-123456789abc'
  capture.append('Thread ID: ' + threadId + '\n')
  capture.append('Thread ID: ' + newer + '\n')
  await Promise.resolve()
  await Promise.resolve()
  expect(persist.mock.calls).toEqual([[newer]])
  capture.append('Thread ID: ' + threadId + '\n')
  capture.stop()
  await Promise.resolve()
  expect(persist).toHaveBeenCalledTimes(1)
})

it('retries an uncommitted ID on subsequent output with a cooldown', async () => {
  vi.useFakeTimers()
  try {
    const persist = vi.fn()
    const validate = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const capture = new CodexLiveIdentityCapture(validate, persist, () => {})
    capture.append('thread_id=' + threadId)
    await Promise.resolve()
    capture.append(' more output')
    expect(validate).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    capture.append(' still running')
    await Promise.resolve()
    expect(validate).toHaveBeenCalledTimes(2)
    expect(persist.mock.calls).toEqual([[threadId]])
  } finally { vi.useRealTimers() }
})
