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

it('reads Antigravity tab-separated models and OpenCode IDs without treating status output as models', () => {
  expect(
    parseModelList(
      'antigravity',
      'Fetching available models...\n\n\x1b[32mgemini-4-neon-high\x1b[0m\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\ngemini-4-neon-high\tGemini 4 Neon (High)\nNo tab here\n\tMissing slug\n--flag\tInvalid slug'
    )
  ).toEqual(['gemini-4-neon-high', 'claude-opus-5-5-high'])
  expect(parseModelList('opencode', 'Available models\nvendor/model-v2\nnot a/model')).toEqual(['vendor/model-v2'])
})
