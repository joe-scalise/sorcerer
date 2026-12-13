import { beforeEach, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database-service'
import { cancelProviderRefresh, listProviders, refreshProviders, resolveLaunchModel } from '../provider-registry'

const execFile = vi.hoisted(() => vi.fn((_command: string, _args: string[], _options: unknown, cb: Function) => {
  setImmediate(() => cb(null, 'Usage: cli --model <model>', ''))
  return { stdin: null }
}))
vi.mock('child_process', () => ({ execFile }))
const settings = new Map<string, string>()
const db = {
  getSetting: (key: string) => settings.get(key),
  setSetting: (key: string, value: string) => settings.set(key, value)
} as unknown as DatabaseService
beforeEach(() => { settings.clear(); execFile.mockClear() })

it('discovers newly shipped providers from an existing cached installation and preserves model settings', async () => {
  settings.set('providerRegistry', JSON.stringify({ providers: [{ id: 'claude', name: 'Claude Code', detected: true, models: ['model'] }], refreshedAt: 1 }))
  settings.set('defaultProvider', 'claude')
  settings.set('defaultModel.claude', 'saved-model')
  const providers = await listProviders(db)
  expect(providers.find(provider => provider.id === 'copilot')).toMatchObject({ detected: true, supportsMcpConfig: true, supportsModelOverride: true })
  expect(providers.find(provider => provider.id === 'claude')).toMatchObject({ isDefault: true, defaultModel: 'saved-model' })
  expect(await resolveLaunchModel(db, 'copilot')).toBe('')
  expect(await resolveLaunchModel(db, 'copilot', 'account-specific-model')).toBe('account-specific-model')
  settings.set('defaultProvider', 'copilot')
  settings.set('defaultModel', 'legacy-claude-model')
  expect(await resolveLaunchModel(db, 'copilot')).toBe('')
})

it('shares a cold scan and launches repeated Codex sessions from the cache', async () => {
  const refresh = refreshProviders(db)
  expect(refreshProviders(db)).toBe(refresh)
  const [providers, listed] = await Promise.all([refresh, listProviders(db)])
  expect(listed).toEqual(providers)
  expect(execFile).toHaveBeenCalledTimes(providers.length)
  const codex = providers.find(provider => provider.id === 'codex')!
  codex.models = ['new', 'alternate']
  settings.set('providerRegistry', JSON.stringify({ providers }))
  settings.set('defaultModel.codex', 'saved-codex-model')
  expect(await resolveLaunchModel(db, 'codex', 'alternate')).toBe('alternate')
  expect(await resolveLaunchModel(db, 'codex')).toBe('saved-codex-model')
  expect(await resolveLaunchModel(db, 'codex', 'my-custom-model')).toBe('my-custom-model')
  expect(execFile).toHaveBeenCalledTimes(providers.length)
})

it('discards a cancelled startup scan and permits a fresh attempt', async () => {
  const refresh = refreshProviders(db)
  cancelProviderRefresh(db)
  await expect(refresh).rejects.toMatchObject({ name: 'AbortError' })
  expect(settings.has('providerRegistry')).toBe(false)
  expect(execFile).toHaveBeenCalledTimes(1)
  expect(await refreshProviders(db)).toHaveLength(5)
})

it('makes detected providers available while waiting for an advertised model command', async () => {
  let finish!: () => void
  execFile.mockImplementation((_command, args, _options, cb) => {
    if (args[0] === '--list-models') {
      finish = () => cb(null, 'auto (Auto)\ngemini-new (New)\ngemini-new (New)', '')
    } else {
      setImmediate(() => cb(null, "Usage: cli --model <model> --list-models 'auto' to let Copilot pick", ''))
    }
    return { stdin: null }
  })
  try {
    const refresh = refreshProviders(db)
    const initial = await listProviders(db)
    expect(initial.find(p => p.id === 'gemini')?.models).toEqual(['auto'])
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish()
    const providers = await refresh
    expect(providers.find(p => p.id === 'gemini')).toMatchObject({ models: ['auto', 'gemini-new'], defaultModel: 'auto', usesFallbackModels: false })
    expect(providers.find(p => p.id === 'copilot')?.defaultModel).toBe('auto')
    expect(await listProviders(db)).toEqual(providers)
  } finally {
    execFile.mockReset()
  }
})
