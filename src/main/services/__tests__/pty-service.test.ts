import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'
import { EventEmitter } from 'node:events'
import os from 'node:os'

const mocked = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node-pty', () => ({ spawn: mocked.spawn }))
vi.mock('electron', () => ({}))
import { PTYService } from '../pty-service'

function setup() {
  const send = vi.fn()
  const window = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow
  const service = new PTYService(window)
  const spawn = (id: string, pid = 42, options: Parameters<PTYService['spawn']>[2] = { command: 'fake-shell' }) => {
    let exitCallback!: (event: { exitCode: number }) => void
    const process = {
      pid,
      kill: vi.fn(), write: vi.fn(), resize: vi.fn(),
      onData: vi.fn(),
      onExit: vi.fn((callback) => { exitCallback = callback })
    }
    mocked.spawn.mockReturnValueOnce(process)
    const started = service.spawn(id, '.', options)
    return {
      ...process, started,
      connect: (value: number) => { process.pid = value },
      output: (data: string) => process.onData.mock.calls[0][0](data),
      exit: (exitCode = 0) => exitCallback({ exitCode })
    }
  }
  return { service, spawn, send }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('PTY color capabilities', () => {
  it('advertises truecolor to providers launched from a desktop without a parent terminal', async () => {
    vi.stubEnv('TERM', undefined)
    vi.stubEnv('COLORTERM', undefined)
    const { spawn } = setup()
    const provider = spawn('session', 42, { command: 'codex' })
    const { name, env } = mocked.spawn.mock.lastCall![2]
    expect(name).toBe('xterm-256color')
    expect(env.TERM).toBe(name)
    expect(env.COLORTERM).toBe('truecolor')
    expect(process.env.TERM).toBeUndefined()
    expect(process.env.COLORTERM).toBeUndefined()
    await provider.exit()
  })

  it('describes the embedded terminal to shells while respecting an explicit color opt-out', async () => {
    vi.stubEnv('TERM', 'dumb')
    vi.stubEnv('COLORTERM', '')
    vi.stubEnv('NO_COLOR', '1')
    const { spawn } = setup()
    const shell = spawn('shell', 42, {})
    const { env } = mocked.spawn.mock.lastCall![2]
    expect(env.TERM).toBe('xterm-256color')
    expect(env.COLORTERM).toBe('truecolor')
    expect(env.NO_COLOR).toBe('1')
    await shell.exit()
  })

  it('keeps one case-insensitive color setting per key on Windows, with launch overrides last', async () => {
    vi.spyOn(os, 'platform').mockReturnValue('win32')
    vi.stubEnv('Term', 'dumb')
    vi.stubEnv('ColorTerm', 'old')
    const { spawn } = setup()
    const session = spawn('custom', 42, {
      command: 'custom',
      env: { Term: 'vt100', COLORTERM: '', CUSTOM: 'yes' }
    })
    const { name, env } = mocked.spawn.mock.lastCall![2]
    expect(name).toBe('vt100')
    expect(env.TERM).toBe(name)
    expect(env.COLORTERM).toBe('')
    expect(env.Term).toBeUndefined()
    expect(env.ColorTerm).toBeUndefined()
    expect(env.CUSTOM).toBe('yes')
    await session.exit()
  })
})

describe('Deferred Windows terminal connections', () => {
  it('reserves a silent launch and resolves only when a positive PID appears', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const shell = spawn('silent', 0)
    const saved = vi.fn()
    const launch = shell.started.then(() => saved(service.getPid('silent')))
    expect(service.isRunning('silent')).toBe(true)
    expect(service.getPid('silent')).toBeUndefined()
    expect(() => service.spawn('silent', '.')).toThrow('still running')
    await vi.advanceTimersByTimeAsync(30)
    expect(saved).not.toHaveBeenCalled()
    shell.connect(128)
    await vi.advanceTimersByTimeAsync(10)
    await launch
    expect(saved).toHaveBeenCalledWith(128)
    expect(vi.getTimerCount()).toBe(0)
    shell.exit()
  })

  it('lets launch state commit before immediate identity output and a rapid exit', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const events: string[] = []
    service.onOutput((_, data) => events.push(data))
    service.onExit((id, code) => { events.push(`${service.scrollback.getScrollback(id)} exited ${code}`) })
    const shell = spawn('fresh', 0)
    const launch = shell.started.then(() => events.push('saved ' + service.getPid('fresh')))
    shell.connect(456)
    shell.output('thread ')
    shell.output('new-id')
    await shell.exit()
    await launch
    expect(events).toEqual(['saved 456', 'thread ', 'new-id', 'thread new-id exited 0'])
    expect(service.isRunning('fresh')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('surfaces failure before a PID exists and still notifies exit listeners', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const onExit = vi.fn()
    service.onExit(onExit)
    const shell = spawn('failed', 0)
    const launch = expect(shell.started).rejects.toThrow('failed to start (exit 2)')
    await shell.exit(2)
    await launch
    expect(onExit).toHaveBeenCalledWith('failed', 2, false, false)
    expect(service.isRunning('failed')).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cannot publish a late PID after a concurrent stop', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const shell = spawn('stopped', 0)
    const launch = expect(shell.started).rejects.toThrow('stopped during launch')
    const stopping = service.killSessionAndWait('stopped')
    shell.connect(789)
    await vi.advanceTimersByTimeAsync(10)
    await launch
    expect(service.getPid('stopped')).toBeUndefined()
    await shell.exit()
    await stopping
    expect(vi.getTimerCount()).toBe(0)
  })

  it('bounds the PID wait without letting a timed-out shell be replaced before exit', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const shell = spawn('timeout', 0)
    const launch = expect(shell.started).rejects.toThrow('did not connect')
    await vi.advanceTimersByTimeAsync(6000)
    await launch
    expect(shell.kill).toHaveBeenCalledOnce()
    expect(() => service.spawn('timeout', '.')).toThrow('still running')
    await shell.exit()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('PTY shutdown before updates', () => {
  it('blocks late spawns during update preparation and allows them again after a failed restart', () => {
    const { service, spawn } = setup()
    service.setSpawnsBlocked(true)
    mocked.spawn.mockClear()
    expect(() => service.spawn('late', '.', { command: 'fake-shell' })).toThrow('preparing to restart')
    expect(mocked.spawn).not.toHaveBeenCalled()
    expect(service.isRunning('late')).toBe(false)
    service.setSpawnsBlocked(false)
    spawn('retry')
    expect(service.isRunning('retry')).toBe(true)
    expect(mocked.spawn).toHaveBeenCalledTimes(1)
  })

  it('waits for every actual exit and invokes all consumers before resolving', async () => {
    const { service, spawn } = setup()
    const first = spawn('first')
    const second = spawn('second')
    const called: string[] = []
    service.onExit((id) => { called.push(`first:${id}`) })
    const waiting = service.killAllAndWaitStrict()
    service.onExit((id) => { called.push(`last:${id}`) })
    let finished = false
    void waiting.then(() => { finished = true; called.push('finished') })
    first.exit()
    await Promise.resolve()
    expect(finished).toBe(false)
    expect(service.isRunning('second')).toBe(false)
    second.exit()
    await waiting
    expect(called).toEqual(['first:first', 'last:first', 'first:second', 'last:second', 'finished'])
    expect(first.kill).toHaveBeenCalledTimes(1)
    expect(second.kill).toHaveBeenCalledTimes(1)
  })

  it('rejects a timeout and continues tracking the live process for retry', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const process = spawn('slow')
    const timedOut = expect(service.killAllAndWaitStrict(100)).rejects.toThrow('did not stop')
    await vi.advanceTimersByTimeAsync(100)
    await timedOut
    expect(service.isRunning('slow')).toBe(false)
    const retry = service.killAllAndWaitStrict(100)
    let finished = false
    void retry.then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    process.exit()
    await retry
    expect(process.kill).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('includes a process previously killed through the ordinary API until actual exit', async () => {
    const { service, spawn } = setup()
    const process = spawn('already-killed')
    const didExit = vi.fn()
    service.onExit(didExit)
    service.kill('already-killed')
    const waiting = service.killAllAndWaitStrict()
    let finished = false
    void waiting.then(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    process.exit()
    await waiting
    expect(process.kill).toHaveBeenCalledOnce()
    expect(didExit).toHaveBeenCalledWith('already-killed', 0, true, true)
  })

  it('waits for a stopped terminal to save its identity before reusing its id', async () => {
    const { service, spawn } = setup()
    const old = spawn('restored')
    let finishSave!: () => void
    service.onExit(() => new Promise<void>(resolve => { finishSave = resolve }))
    service.kill('restored')
    old.exit()
    let ready = false
    const waiting = service.killSessionAndWait('restored').then(() => { ready = true })
    await Promise.resolve()
    expect(ready).toBe(false)
    expect(old.kill).toHaveBeenCalledTimes(1)
    expect(() => service.spawn('restored', '.')).toThrow('saving its exit state')
    finishSave()
    await waiting
    spawn('restored')
    expect(service.isRunning('restored')).toBe(true)
  })

  it('streams resumed terminal output to an existing popout until its window closes', async () => {
    const { service, spawn } = setup()
    const window = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
    const first = spawn('resumed')
    service.addListener('resumed', window as unknown as WebContents)
    const stopping = service.killSessionAndWait('resumed')
    first.exit()
    await stopping
    expect(window.send).toHaveBeenCalledWith('terminal:exit:resumed', 0)
    const next = spawn('resumed')
    const onData = next.onData.mock.calls[0][0]
    onData('new output')
    expect(window.send).toHaveBeenCalledWith('terminal:data:resumed', 'new output')
    window.emit('destroyed')
    onData('after close')
    expect(window.send).toHaveBeenCalledTimes(2)
  })

  it('cleans timers on kill errors and still waits for the other terminals', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    const failed = spawn('failed')
    const other = spawn('other')
    failed.kill.mockImplementationOnce(() => { throw new Error('kill failed') })
    const waiting = service.killAllAndWaitStrict(100)
    let finished = false
    void waiting.catch(() => { finished = true })
    await Promise.resolve()
    expect(finished).toBe(false)
    other.exit()
    await expect(waiting).rejects.toThrow('kill failed')
    expect(vi.getTimerCount()).toBe(0)
    const retry = service.killAllAndWaitStrict(100)
    failed.exit()
    await retry
  })

  it('invokes later persistence listeners even if an earlier listener throws', async () => {
    vi.useFakeTimers()
    const { service, spawn, send } = setup()
    const process = spawn('session')
    send.mockImplementation(() => { throw new Error('window closed') })
    const later = vi.fn()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    service.onExit(() => { throw new Error('persistence failed') })
    service.onExit(later)
    const waiting = service.killAllAndWaitStrict(100)
    process.exit()
    await expect(waiting).rejects.toThrow('persistence failed')
    expect(later).toHaveBeenCalledWith('session', 0, true, true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves permissive timeout behavior for an ordinary application quit', async () => {
    vi.useFakeTimers()
    const { service, spawn } = setup()
    spawn('slow')
    const waiting = service.killAllAndWait(100)
    await vi.advanceTimersByTimeAsync(100)
    await expect(waiting).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('continues ordinary cleanup after a native kill fails and lets other terminals persist', async () => {
    const { service, spawn } = setup()
    const broken = spawn('broken')
    const other = spawn('other')
    broken.kill.mockImplementationOnce(() => { throw new Error('kill failed') })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const waiting = service.killAllAndWait()
    let drained = false
    void waiting.then(() => { drained = true })
    await Promise.resolve()
    expect(drained).toBe(false)
    other.exit()
    await waiting
    expect(logged).toHaveBeenCalledOnce()
    const didExit = vi.fn()
    service.onExit(didExit)
    broken.exit()
    expect(didExit).toHaveBeenCalledWith('broken', 0, false, true)
  })

  it('handles a synchronous exit fired from kill without missing the event', async () => {
    const { service, spawn } = setup()
    const process = spawn('sync')
    process.kill.mockImplementationOnce(() => process.exit())
    await expect(service.killAllAndWaitStrict()).resolves.toBeUndefined()
    await expect(service.killAllAndWaitStrict()).resolves.toBeUndefined()
    expect(process.kill).toHaveBeenCalledTimes(1)
  })
})
