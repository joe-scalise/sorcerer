import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeModels, codexModels, parseModelList } from '../provider-models'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'sorcerer-models-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(dir, { recursive: true, force: true })
})

it('uses visible Codex models in provider priority order, without bundled entries', async () => {
  await writeFile(path.join(dir, 'models_cache.json'), JSON.stringify({ models: [
    { slug: 'gpt-old', priority: 5 }, { slug: 'internal', visibility: 'hide', priority: 0 },
    { slug: 'gpt-new', priority: 1, visibility: 'list' }, null, { slug: '--flag' }
  ] }))
  expect(await codexModels(dir)).toEqual(['gpt-new', 'gpt-old'])
})

it('falls back to the global Codex setting when its cache is incomplete', async () => {
  await writeFile(path.join(dir, 'models_cache.json'), '{')
  await writeFile(path.join(dir, 'config.toml'), 'model = "custom"\n[profiles.test]\nmodel = "other"')
  expect(await codexModels(dir)).toEqual(['custom'])
})

it('skips disabled Claude choices and respects a restricted model list', async () => {
  await writeFile(path.join(dir, '.claude.json'), JSON.stringify({ additionalModelOptionsCache: [
    { value: 'claude-new[1m]' }, { value: 'upgrade-required', disabled: true }
  ] }))
  expect(await claudeModels(dir)).toEqual(['claude-new[1m]', 'opus', 'sonnet', 'haiku'])
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ availableModels: ['sonnet'] }))
  expect(await claudeModels(dir)).toEqual(['sonnet'])
})

it('reads Gemini choices and OpenCode IDs without treating explanatory output as a model', () => {
  expect(parseModelList('gemini', 'gemini-4-pro (Pro)\n Context limit: 123\nauto (Auto)')).toEqual(['auto', 'gemini-4-pro'])
  expect(parseModelList('opencode', 'Available models\nvendor/model-v2\nnot a/model')).toEqual(['vendor/model-v2'])
})
