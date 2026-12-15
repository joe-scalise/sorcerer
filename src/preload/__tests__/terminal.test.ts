import { contextBridge, ipcRenderer } from 'electron'
import { expect, it, vi } from 'vitest'
import type { SorcererAPI } from '../index'
import '../index'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    contextBridge: { exposeInMainWorld: vi.fn() },
    ipcRenderer: Object.assign(new EventEmitter(), { send: vi.fn() })
  }
})

const { terminal } = vi.mocked(contextBridge.exposeInMainWorld).mock.calls[0][1] as SorcererAPI
const channel = 'terminal:data:one'

function attach() {
  const write = vi.fn()
  const detach = terminal.onData('one', write)
  const [command, session, token] = vi.mocked(ipcRenderer.send).mock.lastCall!
  expect([command, session]).toEqual(['terminal:attach', 'one'])
  return { write, detach, token }
}

it('replays through the attachment marker once, preserving colors, chunk boundaries and repeated lines', () => {
  const view = attach()
  ipcRenderer.emit(channel, {}, 'startup\r\n')
  expect(view.write).not.toHaveBeenCalled()
  const snapshot = 'startup\r\n\x1b[1;31'
  ipcRenderer.emit(channel, {}, snapshot, view.token)
  ipcRenderer.emit(channel, {}, 'mred\x1b[0m')
  ipcRenderer.emit(channel, {}, snapshot, view.token)
  ipcRenderer.emit(channel, {}, 'same\r\n')
  ipcRenderer.emit(channel, {}, 'same\r\n')
  expect(view.write.mock.calls).toEqual([[snapshot], ['mred\x1b[0m'], ['same\r\n'], ['same\r\n']])
  view.detach()
  expect(ipcRenderer.listenerCount(channel)).toBe(0)
})

it('ignores a delayed snapshot for a disposed terminal and accepts an empty snapshot', () => {
  const old = attach()
  old.detach()
  const current = attach()
  ipcRenderer.emit(channel, {}, 'old run', old.token)
  ipcRenderer.emit(channel, {}, '', current.token)
  ipcRenderer.emit(channel, {}, 'live')
  expect(old.write).not.toHaveBeenCalled()
  expect(current.write).toHaveBeenCalledExactlyOnceWith('live')
  current.detach()
})

it('keeps an attached terminal live while another view gets its snapshot', () => {
  const first = attach()
  ipcRenderer.emit(channel, {}, 'a', first.token)
  const second = attach()
  ipcRenderer.emit(channel, {}, 'b')
  ipcRenderer.emit(channel, {}, 'ab', second.token)
  ipcRenderer.emit(channel, {}, 'c')
  expect(first.write.mock.calls).toEqual([['a'], ['b'], ['c']])
  expect(second.write.mock.calls).toEqual([['ab'], ['c']])
  first.detach()
  second.detach()
})
