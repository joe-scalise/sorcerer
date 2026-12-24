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

it('upgrades a cached Gemini registry to Antigravity and migrates defaultProvider off gemini', async () => {
  settings.set(
    'providerRegistry',
    JSON.stringify({
      providers: [
        { id: 'claude', name: 'Claude Code', detected: true, models: ['sonnet'] },
        { id: 'gemini', name: 'Gemini CLI', detected: true, models: ['auto'] },
        { id: 'codex', name: 'Codex CLI', detected: true, models: [] },
        { id: 'opencode', name: 'OpenCode', detected: true, models: [] },
        { id: 'copilot', name: 'GitHub Copilot CLI', detected: true, models: [] }
      ],
      refreshedAt: 1
    })
  )
  settings.set('defaultProvider', 'gemini')
  const providers = await listProviders(db)
  expect(providers.some(provider => provider.id === 'gemini')).toBe(false)
  expect(providers.find(provider => provider.id === 'antigravity')).toMatchObject({
    detected: true,
    name: 'Antigravity CLI',
    supportsModelOverride: true,
    defaultModel: ''
  })
  expect(providers.find(provider => provider.id === 'claude')).toMatchObject({ isDefault: true })
  expect(settings.get('defaultProvider')).toBe('claude')
})

it('makes detected providers available while waiting for an advertised model command', async () => {
  let finish!: () => void
  execFile.mockImplementation((_command, args, _options, cb) => {
    if (args[0] === 'models') {
      finish = () =>
        cb(
          null,
          'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\ngemini-4-neon-high\tGemini 4 Neon (High)',
          ''
        )
    } else {
      setImmediate(() =>
        cb(
          null,
          "Usage: agy [options] [command]\n  -m, --model <model>\nCommands:\n  models          List available models\n  'auto' to let Copilot pick",
          ''
        )
      )
    }
    return { stdin: null }
  })
  try {
    const refresh = refreshProviders(db)
    const initial = await listProviders(db)
    expect(initial.find(p => p.id === 'antigravity')?.models).toEqual([])
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish()
    const providers = await refresh
    expect(providers.find(p => p.id === 'antigravity')).toMatchObject({
      models: ['gemini-4-neon-high', 'claude-opus-5-5-high'],
      defaultModel: '',
      usesFallbackModels: false
    })
    expect(providers.find(p => p.id === 'copilot')?.defaultModel).toBe('auto')
    expect(await listProviders(db)).toEqual(providers)
  } finally {
    execFile.mockReset()
  }
})

it('passes runner env defaults and preserves user overrides during non-PTY model discovery', async () => {
  const modelCalls: Array<{ command: string; env?: NodeJS.ProcessEnv }> = []
  const savedAgy = process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  const savedOpenCode = process.env.OPENCODE_DISABLE_AUTOUPDATE
  delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  process.env.OPENCODE_DISABLE_AUTOUPDATE = 'false'
  execFile.mockImplementation((command, args, options, cb) => {
    if (args[0] === 'models') {
      modelCalls.push({ command, env: (options as { env?: NodeJS.ProcessEnv }).env })
      setImmediate(() => cb(null, '', ''))
    } else {
      setImmediate(() =>
        cb(
          null,
          'Usage: cli\n  --model <model>\nCommands:\n  models  List models\n  opencode models',
          ''
        )
      )
    }
    return { stdin: null }
  })
  try {
    await refreshProviders(db)
    expect(modelCalls).toHaveLength(2)
    expect(modelCalls[0].env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(modelCalls[1].env?.OPENCODE_DISABLE_AUTOUPDATE).toBe('false')
  } finally {
    execFile.mockReset()
    if (savedAgy === undefined) delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
    else process.env.AGY_CLI_DISABLE_AUTO_UPDATE = savedAgy
    if (savedOpenCode === undefined) delete process.env.OPENCODE_DISABLE_AUTOUPDATE
    else process.env.OPENCODE_DISABLE_AUTOUPDATE = savedOpenCode
  }
})

it('decorates skipUpdateChecks per provider from DB settings and defaults to true', async () => {
  settings.set(
    'providerRegistry',
    JSON.stringify({
      providers: [
        { id: 'claude', name: 'Claude Code', detected: true, models: [] },
        { id: 'antigravity', name: 'Antigravity CLI', detected: true, models: [] },
        { id: 'codex', name: 'Codex CLI', detected: true, models: [] },
        { id: 'opencode', name: 'OpenCode', detected: true, models: [] },
        { id: 'copilot', name: 'GitHub Copilot CLI', detected: true, models: [] }
      ],
      refreshedAt: 1
    })
  )
  settings.set('skipUpdateChecks.codex', 'false')
  settings.set('skipUpdateChecks.copilot', 'true')

  const providers = await listProviders(db)
  expect(Object.fromEntries(providers.map((p) => [p.id, p.skipUpdateChecks]))).toEqual({
    claude: true,
    antigravity: true,
    codex: false,
    opencode: true,
    copilot: true
  })

  // Also ensure background discovery keeps update checks suppressed even when user toggled off
  const modelCalls: Array<{ command: string; env?: NodeJS.ProcessEnv }> = []
  const savedAgy = process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
  settings.set('skipUpdateChecks.antigravity', 'false')
  execFile.mockImplementation((command, args, options, cb) => {
    if (args[0] === 'models') {
      modelCalls.push({ command, env: (options as { env?: NodeJS.ProcessEnv }).env })
      setImmediate(() => cb(null, '', ''))
    } else {
      setImmediate(() => cb(null, 'Usage: agy\n  --model <model>\nCommands:\n  models  List models', ''))
    }
    return { stdin: null }
  })
  try {
    const refreshed = await refreshProviders(db)
    expect(refreshed.find((p) => p.id === 'antigravity')?.skipUpdateChecks).toBe(false)
    expect(modelCalls.some((call) => call.env?.AGY_CLI_DISABLE_AUTO_UPDATE === 'true')).toBe(true)
    const raw = JSON.parse(settings.get('providerRegistry')!) as { providers: Array<Record<string, unknown>> }
    expect(raw.providers.every((p) => !('skipUpdateChecks' in p))).toBe(true)
  } finally {
    execFile.mockReset()
    if (savedAgy === undefined) delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
    else process.env.AGY_CLI_DISABLE_AUTO_UPDATE = savedAgy
  }
})
