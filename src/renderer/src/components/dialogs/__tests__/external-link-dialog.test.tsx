// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExternalLinkDialog } from '../ExternalLinkDialog'
import { SettingsDialog } from '../SettingsDialog'
import { useUIStore } from '../../../stores/useUIStore'
import { useToastStore } from '../../../stores/useToastStore'

const openExternalMock = vi.fn()

vi.mock('../../../components/TerminalView', () => ({ disposeTerminal: vi.fn() }))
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
    window: {
      openExternal: openExternalMock
    }
  })
}))

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  openExternalMock.mockResolvedValue(undefined)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __APP_VERSION__: '0.0.0-test' })
  localStorage.clear()
  useToastStore.setState({ toasts: [] })
  useUIStore.setState({
    activeDialog: null,
    dialogClosing: false,
    confirmExternalLinks: true,
    pendingExternalLink: null
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

function getButton(label: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
    (item) => item.textContent?.trim() === label
  )
  if (!btn) throw new Error(`Button "${label}" not found`)
  return btn
}

describe('ExternalLinkDialog', () => {
  it('shows the full URL and highlights the origin/host for spoof-resistance', async () => {
    await act(async () => {
      root.render(<ExternalLinkDialog />)
      useUIStore.getState().requestOpenExternalLink('https://trusted.example.evil.test/login?next=/home')
    })

    expect(host.querySelector('.dialog-title')?.textContent).toBe('Open external link?')
    expect(host.querySelector('.external-link-dialog__host')?.textContent).toBe('trusted.example.evil.test')
    expect(host.querySelector('.external-link-dialog__origin')?.textContent).toBe('https://trusted.example.evil.test')
    expect(host.querySelector('.external-link-dialog__url-box')?.textContent).toBe(
      'https://trusted.example.evil.test/login?next=/home'
    )
  })

  it('Cancel closes the dialog without opening the URL or persisting Don\'t ask me again', async () => {
    await act(async () => {
      root.render(<ExternalLinkDialog />)
      useUIStore.getState().requestOpenExternalLink('https://example.com/a')
    })

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    expect(checkbox.checked).toBe(true)

    await act(async () => getButton('Cancel').click())

    expect(openExternalMock).not.toHaveBeenCalled()
    expect(useUIStore.getState().pendingExternalLink).toBeNull()
    expect(useUIStore.getState().confirmExternalLinks).toBe(true)
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('Open Link calls openExternal with the exact URL and keeps confirmation enabled by default', async () => {
    await act(async () => {
      root.render(<ExternalLinkDialog />)
      useUIStore.getState().requestOpenExternalLink('https://example.com/docs')
    })

    await act(async () => getButton('Open Link').click())

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith('https://example.com/docs')
    expect(useUIStore.getState().pendingExternalLink).toBeNull()
    expect(useUIStore.getState().confirmExternalLinks).toBe(true)
  })

  it('persists confirmExternalLinks=false only when Don\'t ask me again is checked on Open Link', async () => {
    await act(async () => {
      root.render(<ExternalLinkDialog />)
      useUIStore.getState().requestOpenExternalLink('https://example.com/first')
    })

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    await act(async () => getButton('Open Link').click())

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith('https://example.com/first')
    expect(useUIStore.getState().confirmExternalLinks).toBe(false)

    // Subsequent requests open directly without reopening the dialog.
    openExternalMock.mockClear()
    await act(async () => {
      useUIStore.getState().requestOpenExternalLink('https://example.com/second')
    })

    expect(openExternalMock).toHaveBeenCalledExactlyOnceWith('https://example.com/second')
    expect(useUIStore.getState().pendingExternalLink).toBeNull()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
  })

  it('Settings toggle re-enables external terminal link confirmation', async () => {
    useUIStore.setState({ activeDialog: 'settings', confirmExternalLinks: false })
    await act(async () => root.render(<SettingsDialog />))

    const sessionsNav = Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')).find(
      (btn) => btn.textContent?.trim() === 'Sessions'
    )!
    await act(async () => sessionsNav.click())

    const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Confirm external terminal links"]')!
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    await act(async () => toggle.click())
    expect(useUIStore.getState().confirmExternalLinks).toBe(true)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('shows an error toast and keeps confirmation enabled when openExternal fails', async () => {
    openExternalMock.mockRejectedValueOnce(new Error('Browser unavailable'))
    await act(async () => {
      root.render(<ExternalLinkDialog />)
      useUIStore.getState().requestOpenExternalLink('https://example.com/fail')
    })

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    await act(async () => getButton('Open Link').click())

    expect(useUIStore.getState().pendingExternalLink).toBeNull()
    expect(useUIStore.getState().confirmExternalLinks).toBe(true)
    expect(useToastStore.getState().toasts[0]?.type).toBe('error')
    expect(useToastStore.getState().toasts[0]?.message).toContain('Browser unavailable')
  })
})
