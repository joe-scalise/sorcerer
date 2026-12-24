import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database-service'
import type { PTYService } from '../pty-service'

vi.mock('electron', () => ({}))
vi.mock('fs', () => ({ default: { mkdirSync: vi.fn() } }))
vi.mock('../../ipc/shared-handlers', () => ({
  ensureProviderTrust: vi.fn(),
  collectProviderExcludeIds: () => new Set<string>(),
  snapshotProviderLaunchExclusions: () => () => {},
  clearProviderLaunchExclusions: vi.fn()
}))
vi.mock('../provider-registry', () => ({ resolveLaunchModel: () => 'test-model' }))
vi.mock('../provider-runners', () => {
  const runner = { getArgs: () => [], resolveBinary: () => 'test-agent', getEnv: () => ({}) }
  return {
    getProviderRunner: () => runner,
    findProviderRunner: () => runner,
    requireProviderRunner: () => runner,
    isDeprecatedProvider: () => false,
    shouldSkipProviderUpdateChecks: (getSetting: (key: string) => string | undefined, providerId: string) =>
      getSetting(`skipUpdateChecks.${providerId}`) !== 'false'
  }
})

import { AgentOrchestrator } from '../agent-orchestrator'

function setup(hasHistory = false) {
  const agent = { id: 'agent-one', name: 'Scheduled agent', mission: 'Check work', schedule_minutes: 1, last_run_at: 0, provider: 'claude', model: 'test-model' }
  const db = {
    getSetting: vi.fn(() => 'true'),
    listAgents: vi.fn(() => [agent]), getAgent: vi.fn(() => agent),
    getLatestAgentRun: vi.fn(() => hasHistory ? {} : undefined),
    updateAgent: vi.fn(), saveAgentRun: vi.fn(), listAgentRuns: vi.fn(() => [])
  }
  const pty = {
    isRunning: vi.fn(() => false), spawn: vi.fn(), write: vi.fn(), getPid: vi.fn(() => 123),
    onExit: vi.fn<(listener: (id: string, code: number) => void) => void>(),
    scrollback: { getScrollback: vi.fn(() => 'Finished work') }
  }
  const orchestrator = new AgentOrchestrator(db as unknown as DatabaseService, pty as unknown as PTYService, null)
  return { orchestrator, db, pty }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => vi.useRealTimers())

describe('agent orchestrator restart lifecycle', () => {
  it('never schedules or runs Agents while the feature is disabled', async () => {
    const { orchestrator, db, pty } = setup()
    db.getSetting.mockReturnValue('false')
    orchestrator.start()
    await orchestrator.runNow('agent-one')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(pty.spawn).not.toHaveBeenCalled()
    expect(db.listAgents).not.toHaveBeenCalled()
    expect(pty.onExit).not.toHaveBeenCalled()
    // Saving the preference cannot start work in the current process.
    db.getSetting.mockReturnValue('true')
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(pty.spawn).not.toHaveBeenCalled()
  })

  it('cancels the startup check when stopped before its first scheduled poll', async () => {
    const { orchestrator, pty, db } = setup()
    orchestrator.start()
    orchestrator.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(db.listAgents).not.toHaveBeenCalled()
    expect(pty.spawn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resumes with a fresh startup delay and exactly one exit listener', async () => {
    const { orchestrator, pty } = setup()
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(4_000)
    orchestrator.stop()
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pty.spawn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(pty.spawn).toHaveBeenCalledOnce()
    expect(pty.onExit).toHaveBeenCalledOnce()
    orchestrator.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not launch a startup-requested mission while stopped', async () => {
    const { orchestrator, pty } = setup()
    orchestrator.start()
    orchestrator.stop()
    await orchestrator.runNow('agent-one')
    expect(pty.spawn).not.toHaveBeenCalled()
  })

  it('cancels delayed mission input during update shutdown', async () => {
    const { orchestrator, pty } = setup(true)
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pty.spawn).toHaveBeenCalledOnce()
    pty.isRunning.mockReturnValue(true)
    orchestrator.stop()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pty.write).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still captures running agent exits after scheduling has stopped', async () => {
    const { orchestrator, pty, db } = setup()
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(5_000)
    orchestrator.stop()
    pty.onExit.mock.calls[0][0]('agent-one', 0)
    await Promise.resolve()
    expect(db.saveAgentRun).toHaveBeenCalledWith(expect.objectContaining({ agent_id: 'agent-one', output: 'Finished work' }))
    expect(db.updateAgent).toHaveBeenLastCalledWith('agent-one', expect.objectContaining({ status: 'idle', pid: null }))
  })

  it('does not send a completed run\'s delayed mission to a replacement terminal', async () => {
    const { orchestrator, pty } = setup(true)
    orchestrator.start()
    await vi.advanceTimersByTimeAsync(5_000)
    pty.onExit.mock.calls[0][0]('agent-one', 0)
    await Promise.resolve()
    pty.isRunning.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pty.write).not.toHaveBeenCalled()
    orchestrator.stop()
  })

  it('propagates run persistence failure to the PTY exit collector and permits a later retry', async () => {
    const { orchestrator, pty, db } = setup()
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('Disk full')
    try {
      orchestrator.start()
      await vi.advanceTimersByTimeAsync(5_000)
      orchestrator.stop()
      db.saveAgentRun.mockImplementationOnce(() => { throw failure })
      expect(() => pty.onExit.mock.calls[0][0]('agent-one', 0)).toThrow(failure)
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('Failed to complete agent run'), failure)
      orchestrator.start()
      await orchestrator.runNow('agent-one')
      expect(pty.spawn).toHaveBeenCalledTimes(2)
      orchestrator.stop()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      errorLog.mockRestore()
    }
  })
})
