import { expect, it, vi } from 'vitest'
import { BrowserWindow } from 'electron'
import { PopoutService } from '../popout-service'
import type { Session } from '../../../shared/session'

vi.mock('electron', () => ({ BrowserWindow: class {
  webContents = { send: vi.fn() }
  isDestroyed = () => false
  isMinimized = () => true
  restore = vi.fn()
  focus = vi.fn()
  loadFile = vi.fn()
  loadURL = vi.fn()
  on = vi.fn()
} }))

it('restores an existing window and targets its second panel without registering it again', () => {
  const service = new PopoutService(new BrowserWindow())
  const info = { panelType: 'terminal', panelId: 'a', entityName: 'A', themeId: 'default' }
  const first = service.open(info)
  expect(first.created).toBe(true)
  service.updatePanels(first.windowId, ['a', 'b'])
  for (let i = 0; i < 2; i++) {
    const jump = service.open({ ...info, panelId: 'b' })
    expect(jump.win).toBe(first.win)
    expect(jump.created).toBe(false)
  }
  expect(first.win.on).toHaveBeenCalledOnce()
  expect(first.win.restore).toHaveBeenCalledBefore(vi.mocked(first.win.focus))
  expect(first.win.webContents.send).toHaveBeenCalledWith('popout:focus-panel', 'b')
  expect(service.getAllWindows()).toHaveLength(1)
})

it('reports a hidden sibling exit to Workspace and its owning popout only', () => {
  const main = new BrowserWindow()
  const service = new PopoutService(main)
  const info = { panelType: 'terminal', panelId: 'a', entityName: 'A', themeId: 'default' }
  const first = service.open(info)
  const other = service.open({ ...info, panelId: 'c' })
  service.updatePanels(first.windowId, ['a', 'b'])
  const saved = { id: 'b', status: 'idle', pid: null, last_exit_code: 13 } as Session
  service.publishSession(saved)
  for (const win of [main, first.win]) {
    expect(win.webContents.send).toHaveBeenCalledWith('popout:sessionUpdated', 'b', 'idle', null, saved)
  }
  expect(other.win.webContents.send).not.toHaveBeenCalled()
  service.updatePanels(first.windowId, ['a'])
  service.publishSession(saved)
  expect(first.win.webContents.send).toHaveBeenCalledTimes(1)
})
