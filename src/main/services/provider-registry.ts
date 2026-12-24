import { cliModels, localModels } from './provider-models'
import { probeProviderBinary } from './provider-probe'
import { DatabaseService } from './database-service'
import {
  findProviderRunner,
  getProviderRunners,
  shouldSkipProviderUpdateChecks,
  type ProviderRunner
} from './provider-runners'

const PROVIDER_REGISTRY_KEY = 'providerRegistry'
const LEGACY_DEFAULT_MODEL_KEY = 'defaultModel'

interface StoredProviderEntry {
  id: string
  name: string
  apiKeyEnv: string | null
  binaryPath: string | null
  detected: boolean
  detectionError?: string
  supportsMcpConfig: boolean
  supportsModelOverride: boolean
  supportsRemoteControl: boolean
  supportsSystemPrompt: boolean
  models: string[]
  usesFallbackModels: boolean
  lastCheckedAt: number
}

interface StoredProviderRegistry {
  providers: StoredProviderEntry[]
  refreshedAt: number
}

export interface ProviderRegistryEntry extends StoredProviderEntry {
  defaultModel: string
  isDefault: boolean
  skipUpdateChecks: boolean
}

export async function getDefaultProviderId(db: DatabaseService): Promise<string> {
  const providers = await listProviders(db)
  return providers.find((provider) => provider.isDefault)?.id || providers[0]?.id || 'claude'
}

export async function resolveLaunchModel(
  db: DatabaseService,
  providerId: string,
  requestedModel?: string
): Promise<string> {
  const providers = await listProviders(db)
  const provider = providers.find((entry) => entry.id === providerId)
  if (!provider || !provider.supportsModelOverride) return ''

  const normalizedRequested = requestedModel?.trim() || ''
  return normalizedRequested || provider.defaultModel || ''
}

export async function listProviders(db: DatabaseService, readLocalCatalogs = false): Promise<ProviderRegistryEntry[]> {
  const cached = readStoredRegistry(db)
  if (!cached || cached.providers.length !== getProviderRunners().length || getProviderRunners().some(runner => !cached.providers.some(provider => provider.id === runner.id))) {
    return pendingRefreshes.get(db)?.detected ?? refreshProviders(db)
  }
  if (readLocalCatalogs) {
    // Refresh file-backed catalogs when a picker opens, even during a long
    // running app session. Keep this I/O off the session restoration path.
    await Promise.all(cached.providers.map(async provider => {
      if (!provider.supportsModelOverride || !['codex', 'claude'].includes(provider.id)) return
      const models = await localModels(provider.id)
      provider.models = dedupeModels(models)
      provider.usesFallbackModels = false
    }))
  }
  return decorateProviders(db, cached.providers)
}

const pendingRefreshes = new WeakMap<DatabaseService, {
  detected: Promise<ProviderRegistryEntry[]>
  result: Promise<ProviderRegistryEntry[]>
  controller: AbortController
}>()

export function cancelProviderRefresh(db: DatabaseService): void {
  pendingRefreshes.get(db)?.controller.abort()
}

export function refreshProviders(db: DatabaseService): Promise<ProviderRegistryEntry[]> {
  const pending = pendingRefreshes.get(db)
  if (pending) return pending.result
  const controller = new AbortController()
  const help = new Map<string, string>()
  const detected = probeProviders(db, controller.signal, help)
  // Cold callers can use the detected providers before the slower model-list
  // commands finish. Startup broadcasts providers:updated after the full scan.
  const result = detected.then(async providers => {
    const entries: StoredProviderEntry[] = []
    for (const { defaultModel, isDefault, skipUpdateChecks, ...provider } of providers) {
      if (provider.supportsModelOverride && provider.binaryPath) {
        const runner = findProviderRunner(provider.id)
        // Always suppress update checks during background model discovery scans.
        const env = { ...process.env, ...runner?.getEnv('provider-models', { skipUpdateChecks: true }) }
        const models = await cliModels(provider.id, provider.binaryPath, help.get(provider.id) || '', controller.signal, env).catch(() => [])
        controller.signal.throwIfAborted()
        if (models.length) {
          provider.models = dedupeModels(models)
          provider.usesFallbackModels = false
        }
      }
      entries.push(provider)
    }
    controller.signal.throwIfAborted()
    db.setSetting(PROVIDER_REGISTRY_KEY, JSON.stringify({
      providers: entries,
      refreshedAt: Math.floor(Date.now() / 1000)
    } satisfies StoredProviderRegistry))
    return decorateProviders(db, entries)
  }).finally(() => pendingRefreshes.delete(db))
  pendingRefreshes.set(db, { detected, result, controller })
  return result
}

async function probeProviders(db: DatabaseService, signal: AbortSignal, help: Map<string, string>): Promise<ProviderRegistryEntry[]> {
  const checkedAt = Math.floor(Date.now() / 1000)
  const providers: StoredProviderEntry[] = []
  // Probe one CLI at a time so startup doesn't launch several large runtimes at once.
  for (const runner of getProviderRunners()) {
    providers.push(await probeRunner(runner, checkedAt, signal, help))
    signal.throwIfAborted()
  }
  return decorateProviders(db, providers)
}

function decorateProviders(
  db: DatabaseService,
  providers: StoredProviderEntry[]
): ProviderRegistryEntry[] {
  const defaultProviderId = ensureDefaultProvider(db, providers)
  return providers.map((provider) => ({
    ...provider,
    defaultModel: getDefaultModel(db, provider, defaultProviderId),
    isDefault: provider.id === defaultProviderId,
    skipUpdateChecks: shouldSkipProviderUpdateChecks((key) => db.getSetting(key), provider.id)
  }))
}

function ensureDefaultProvider(
  db: DatabaseService,
  providers: StoredProviderEntry[]
): string {
  const savedDefault = db.getSetting('defaultProvider')
  const detectedProviders = providers.filter((provider) => provider.detected)
  const fallbackDefault = detectedProviders[0]?.id || providers[0]?.id || 'claude'
  const nextDefault = savedDefault && detectedProviders.some((provider) => provider.id === savedDefault)
    ? savedDefault
    : fallbackDefault

  if (nextDefault && nextDefault !== savedDefault) {
    db.setSetting('defaultProvider', nextDefault)
  }

  return nextDefault
}

function getDefaultModel(
  db: DatabaseService,
  provider: StoredProviderEntry,
  defaultProviderId: string
): string {
  const keyedValue = db.getSetting(getDefaultModelSettingKey(provider.id))
  if (keyedValue) return keyedValue

  if (getProviderRunners().find(runner => runner.id === provider.id)?.usesCliModelDefault) {
    return provider.models.includes('auto') ? 'auto' : ''
  }

  const legacyValue = db.getSetting(LEGACY_DEFAULT_MODEL_KEY)
  if (keyedValue === undefined && legacyValue && provider.id === defaultProviderId) {
    return legacyValue
  }

  return provider.models[0] || ''
}

function getDefaultModelSettingKey(providerId: string): string {
  return `defaultModel.${providerId}`
}

function readStoredRegistry(db: DatabaseService): StoredProviderRegistry | null {
  const raw = db.getSetting(PROVIDER_REGISTRY_KEY)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as StoredProviderRegistry
    if (!Array.isArray(parsed.providers)) return null
    return parsed
  } catch {
    return null
  }
}

async function probeRunner(
  runner: ProviderRunner,
  checkedAt: number,
  signal: AbortSignal,
  help: Map<string, string>
): Promise<StoredProviderEntry> {
  let binaryPath = runner.id
  let probe: Awaited<ReturnType<typeof probeProviderBinary>>
  try {
    binaryPath = runner.resolveBinary()
    probe = await probeProviderBinary(binaryPath, runner, signal)
  } catch (error) {
    probe = { detected: false, supportsModelFlag: false, error: error instanceof Error ? error.message : 'CLI detection failed.' }
  }
  if (probe.help) help.set(runner.id, probe.help)
  const models = probe.detected && probe.supportsModelFlag
    ? await localModels(runner.id, probe.help).catch(() => [])
    : []

  return {
    id: runner.id,
    name: runner.name,
    apiKeyEnv: runner.apiKeyEnv,
    binaryPath: probe.detected ? binaryPath : null,
    detected: probe.detected,
    detectionError: probe.detected ? undefined : probe.error,
    supportsMcpConfig: runner.capabilities.supportsMcpConfig,
    supportsModelOverride: runner.capabilities.supportsModelOverride && probe.supportsModelFlag,
    supportsRemoteControl: runner.capabilities.supportsRemoteControl,
    supportsSystemPrompt: runner.capabilities.supportsSystemPrompt,
    models: dedupeModels(models.length ? models : runner.fallbackModels),
    usesFallbackModels: !models.length && runner.fallbackModels.length > 0,
    lastCheckedAt: checkedAt
  }
}

function dedupeModels(models: string[]): string[] {
  const seen = new Set<string>()
  const deduped: string[] = []
  for (const model of models) {
    const normalized = model.trim()
    if (!normalized || seen.has(normalized)) continue
    seen.add(normalized)
    deduped.push(normalized)
  }
  return deduped
}
