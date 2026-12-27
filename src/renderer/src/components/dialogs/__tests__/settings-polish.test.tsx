// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../SettingsDialog'
import { useUIStore } from '../../../stores/useUIStore'

const mocks = vi.hoisted(() => ({
  accountPicture: vi.fn<() => Promise<string | null>>(async () => 'data:image/png;base64,abc')
}))

vi.mock('../../../components/TerminalView', () => ({ disposeTerminal: vi.fn() }))
vi.mock('../../../stores/useToastStore', () => ({
  useToastStore: () => ({ addToast: vi.fn() })
}))
vi.mock('../../../stores/useInboxStore', () => ({
  useInboxStore: (selector: (state: { enabled: boolean }) => unknown) => selector({ enabled: true })
}))
vi.mock('../../../stores/useRightPanelStore', () => ({
  useRightPanelStore: (selector: (state: { notepadEnabled: boolean; setInboxEnabled: () => void; setNotepadEnabled: () => void }) => unknown) =>
    selector({ notepadEnabled: true, setInboxEnabled: vi.fn(), setNotepadEnabled: vi.fn() })
}))
vi.mock('../../../stores/useSessionHistory', () => ({
  useSessionHistory: { getState: () => ({ clear: vi.fn() }) }
}))
vi.mock('../../../hooks/useAnimationSettings', () => ({
  saveAnimationSetting: vi.fn(),
  useAnimationSettings: () => ({ emptyAnimation: 'ascii', particlesEnabled: false, particleIntensity: 0.5 })
}))
vi.mock('../../../hooks/useProviders', () => ({
  useProviders: () => ({
    providers: [],
    detectedProviders: [],
    defaultProvider: null,
    loading: false,
    reload: vi.fn(),
    refresh: vi.fn()
  })
}))
vi.mock('../../../features', () => ({
  getFeatures: () => ({ standaloneAgents: false })
}))
vi.mock('../../Updates', () => ({
  UpdateActions: () => null,
  UpdateSummary: () => null
}))
vi.mock('../../../api/client', () => ({
  isElectron: true,
  getApi: () => ({
    settings: {
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined)
    },
    system: {
      userInfo: vi.fn().mockResolvedValue({ username: 'alice' }),
      accountPicture: mocks.accountPicture
    }
  })
}))

let host: HTMLDivElement
let root: Root
let originalPlatform: string | undefined

async function openTab(label: string) {
  await act(async () => root.render(<SettingsDialog />))
  const nav = Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')).find(
    (btn) => btn.textContent?.trim() === label
  )!
  await act(async () => nav.click())
}

function getShortcutRows(): Map<string, string> {
  const rows = new Map<string, string>()
  for (const row of host.querySelectorAll('.settings-shortcut-row')) {
    const keys = row.querySelector('.settings-kbd')?.textContent?.trim() ?? ''
    const action = row.querySelector('.settings-shortcut-action')?.textContent?.trim() ?? ''
    rows.set(keys, action)
  }
  return rows
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __APP_VERSION__: '0.0.0-test' })
  originalPlatform = document.documentElement.dataset.platform
  document.documentElement.dataset.platform = 'win32'
  useUIStore.setState({ activeDialog: 'settings', dialogClosing: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  if (originalPlatform === undefined) delete document.documentElement.dataset.platform
  else document.documentElement.dataset.platform = originalPlatform
})

describe('SettingsDialog polish', () => {
  it('uses platform-neutral system account picture copy in ProfileTab', async () => {
    await openTab('Profile')
    expect(host.querySelector('.profile-avatar-source')?.textContent?.trim()).toBe('System account picture')
    expect(host.querySelector('.profile-avatar-hint')?.textContent).toContain('system account picture')
    expect(host.textContent).not.toContain('Windows account picture')
  })

  it('lists updated Escape, panel drag, and platform-aware hyperlink shortcuts in KeybindingsTab', async () => {
    await openTab('Keybindings')
    const winRows = getShortcutRows()
    expect(winRows.get('Escape')).toBe('Clear search, exit Focus Mode, unmaximize, or close panel')
    expect(winRows.get('Drag panel titlebar')).toBe('Swap or dock split panels')
    expect(winRows.get('Ctrl + Click')).toBe('Open terminal hyperlink')

    document.documentElement.dataset.platform = 'darwin'
    await act(async () => root.render(<SettingsDialog />))
    const macNav = Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')).find(
      (btn) => btn.textContent?.trim() === 'Keybindings'
    )!
    await act(async () => macNav.click())
    const macRows = getShortcutRows()
    expect(macRows.get('Cmd + Click')).toBe('Open terminal hyperlink')
    expect(macRows.has('Ctrl + Click')).toBe(false)
  })
})
