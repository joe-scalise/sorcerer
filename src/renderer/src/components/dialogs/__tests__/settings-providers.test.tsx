// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsDialog } from '../SettingsDialog'
import type { ProviderInfo } from '../../../types'

const mocks = vi.hoisted(() => ({
  ui: {
    activeDialog: 'settings',
    dialogClosing: false,
    closeDialog: vi.fn(),
    showProviderBadges: true,
    setShowProviderBadges: vi.fn(),
    groupShadows: false,
    setGroupShadows: vi.fn(),
    resetSidebarLayout: vi.fn()
  },
  settingsGet: vi.fn(),
  settingsSet: vi.fn(),
  reload: vi.fn(),
  refresh: vi.fn(),
  addToast: vi.fn(),
  desktop: true,
  providers: [] as ProviderInfo[]
}))

vi.mock('../../../stores/useUIStore', () => ({
  useUIStore: (selector?: (state: typeof mocks.ui) => unknown) => (selector ? selector(mocks.ui) : mocks.ui)
}))
vi.mock('../../../stores/useToastStore', () => ({
  useToastStore: () => ({ addToast: mocks.addToast })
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
    providers: mocks.providers,
    detectedProviders: mocks.providers.filter((p) => p.detected),
    defaultProvider: mocks.providers.find((p) => p.isDefault) || null,
    loading: false,
    reload: mocks.reload,
    refresh: mocks.refresh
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
  get isElectron() {
    return mocks.desktop
  },
  getApi: () => ({
    settings: {
      get: mocks.settingsGet,
      set: mocks.settingsSet
    }
  })
}))

function makeProvider(overrides: Partial<ProviderInfo> & Pick<ProviderInfo, 'id' | 'name'>): ProviderInfo {
  return {
    apiKeyEnv: null,
    binaryPath: `/bin/${overrides.id}`,
    detected: true,
    supportsMcpConfig: false,
    supportsModelOverride: true,
    supportsRemoteControl: false,
    supportsSystemPrompt: false,
    models: [],
    usesFallbackModels: false,
    lastCheckedAt: 1_760_000_000,
    defaultModel: '',
    isDefault: false,
    skipUpdateChecks: true,
    ...overrides
  }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __APP_VERSION__: '0.0.0-test' })
  vi.clearAllMocks()
  mocks.desktop = true
  mocks.ui.activeDialog = 'settings'
  mocks.settingsGet.mockResolvedValue(undefined)
  mocks.settingsSet.mockResolvedValue(undefined)
  mocks.reload.mockResolvedValue(undefined)
  mocks.refresh.mockResolvedValue(undefined)
  mocks.providers = [
    makeProvider({ id: 'claude', name: 'Claude Code', isDefault: true, skipUpdateChecks: true }),
    makeProvider({ id: 'codex', name: 'Codex CLI', skipUpdateChecks: false }),
    makeProvider({ id: 'copilot', name: 'GitHub Copilot CLI', detected: false, binaryPath: null, skipUpdateChecks: true })
  ]
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

async function openProvidersTab() {
  await act(async () => root.render(<SettingsDialog />))
  const providersNav = Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')).find(
    (btn) => btn.textContent?.trim() === 'Providers'
  )!
  await act(async () => providersNav.click())
}

describe('Settings → Providers skip update checks toggle', () => {
  it('renders a toggle per provider reflecting skipUpdateChecks and disables missing providers', async () => {
    await openProvidersTab()

    const claudeToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for Claude Code"]')!
    const codexToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for Codex CLI"]')!
    const copilotToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for GitHub Copilot CLI"]')!

    expect(claudeToggle.getAttribute('aria-checked')).toBe('true')
    expect(claudeToggle.disabled).toBe(false)
    expect(codexToggle.getAttribute('aria-checked')).toBe('false')
    expect(codexToggle.disabled).toBe(false)
    expect(copilotToggle.getAttribute('aria-checked')).toBe('true')
    expect(copilotToggle.disabled).toBe(true)
    expect(host.textContent).toContain('Suppresses startup update banners on next launch. Explicit env vars still win.')
  })

  it('persists skipUpdateChecks.<providerId> via settings.set, reloads, and dispatches update event', async () => {
    const onUpdated = vi.fn()
    window.addEventListener('sorcerer:providers-updated', onUpdated)
    try {
      await openProvidersTab()

      const claudeToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for Claude Code"]')!
      const codexToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for Codex CLI"]')!

      await act(async () => claudeToggle.click())
      expect(mocks.settingsSet).toHaveBeenCalledWith('skipUpdateChecks.claude', 'false')
      expect(mocks.reload).toHaveBeenCalledTimes(1)
      expect(onUpdated).toHaveBeenCalledTimes(1)

      await act(async () => codexToggle.click())
      expect(mocks.settingsSet).toHaveBeenCalledWith('skipUpdateChecks.codex', 'true')
      expect(mocks.reload).toHaveBeenCalledTimes(2)
      expect(onUpdated).toHaveBeenCalledTimes(2)
    } finally {
      window.removeEventListener('sorcerer:providers-updated', onUpdated)
    }
  })

  it('shows an error toast when saving fails', async () => {
    mocks.settingsSet.mockRejectedValueOnce(new Error('DB write failed'))
    await openProvidersTab()

    const claudeToggle = host.querySelector<HTMLButtonElement>('[aria-label="Skip update checks for Claude Code"]')!
    await act(async () => claudeToggle.click())

    expect(mocks.addToast).toHaveBeenCalledWith(
      'Failed to save update check preference: DB write failed',
      'error'
    )
  })
})
