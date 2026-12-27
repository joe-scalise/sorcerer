// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../SettingsDialog'
import { useUIStore } from '../../../stores/useUIStore'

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
    }
  })
}))

let host: HTMLDivElement
let root: Root

function setRangeValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function openAppearanceTab() {
  await act(async () => root.render(<SettingsDialog />))
  const nav = Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')).find(
    (btn) => btn.textContent?.trim() === 'Appearance'
  )!
  await act(async () => nav.click())
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __APP_VERSION__: '0.0.0-test' })
  localStorage.clear()
  useUIStore.setState({
    activeDialog: 'settings',
    dialogClosing: false,
    spotlightMode: true,
    spotlightBlur: 1.6,
    spotlightIncludeSidebars: false
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('Settings → Appearance Spotlight controls', () => {
  it('shows Spotlight enabled by default with blur slider and sidebar toggle', async () => {
    await openAppearanceTab()

    const spotlightToggle = host.querySelector<HTMLButtonElement>('[aria-label="Spotlight mode"]')!
    const blurSlider = host.querySelector<HTMLInputElement>('[aria-label="Spotlight background blur"]')!
    const sidebarsToggle = host.querySelector<HTMLButtonElement>('[aria-label="Include sidebars in Spotlight"]')!

    expect(spotlightToggle.getAttribute('aria-checked')).toBe('true')
    expect(blurSlider.min).toBe('0')
    expect(blurSlider.max).toBe('6')
    expect(blurSlider.step).toBe('0.2')
    expect(blurSlider.value).toBe('1.6')
    expect(host.textContent).toContain('1.6px')
    expect(sidebarsToggle.getAttribute('aria-checked')).toBe('false')
    expect(host.textContent).toContain('Dim and blur unfocused panels to keep focus on the active panel')
    expect(host.textContent).toContain('Strength of the background blur on dimmed panels')
    expect(host.textContent).toContain('Also dim the left sidebar and right Inbox/Notepad panel while working in a session (restores on hover or focus)')
  })

  it('updates spotlightBlur and displays Off at 0, and toggles spotlightIncludeSidebars', async () => {
    await openAppearanceTab()

    const blurSlider = host.querySelector<HTMLInputElement>('[aria-label="Spotlight background blur"]')!
    await act(async () => setRangeValue(blurSlider, '3.4'))
    expect(useUIStore.getState().spotlightBlur).toBe(3.4)
    expect(host.textContent).toContain('3.4px')

    await act(async () => setRangeValue(blurSlider, '0'))
    expect(useUIStore.getState().spotlightBlur).toBe(0)
    expect(blurSlider.parentElement?.textContent).toBe('Off')

    const sidebarsToggle = host.querySelector<HTMLButtonElement>('[aria-label="Include sidebars in Spotlight"]')!
    await act(async () => sidebarsToggle.click())
    expect(useUIStore.getState().spotlightIncludeSidebars).toBe(true)
    expect(sidebarsToggle.getAttribute('aria-checked')).toBe('true')
  })

  it('hides blur slider and Include sidebars toggle when Spotlight mode is turned off', async () => {
    await openAppearanceTab()

    const spotlightToggle = host.querySelector<HTMLButtonElement>('[aria-label="Spotlight mode"]')!
    await act(async () => spotlightToggle.click())

    expect(useUIStore.getState().spotlightMode).toBe(false)
    expect(spotlightToggle.getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[aria-label="Spotlight background blur"]')).toBeNull()
    expect(host.querySelector('[aria-label="Include sidebars in Spotlight"]')).toBeNull()
  })
})
