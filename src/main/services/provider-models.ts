import { execFile } from 'child_process'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { stripVTControlCharacters } from 'util'

function modelId(value: unknown): value is string {
  return typeof value === 'string' && /^[\w][\w./:@+-]*(?:\[1m\])?$/i.test(value) && value.length <= 256
}

async function readLocal(file: string): Promise<string> {
  try {
    const stat = await fs.stat(file)
    if (stat.isFile() && stat.size <= 8 * 1024 * 1024) return await fs.readFile(file, 'utf8')
  } catch { /* A fresh CLI install may have no catalog yet. */ }
  return ''
}

async function readJson(file: string) {
  try { return JSON.parse(await readLocal(file)) ?? {} } catch { return {} }
}

export async function codexModels(dir = process.env.CODEX_HOME || path.join(os.homedir(), '.codex')): Promise<string[]> {
  const cache = await readJson(path.join(dir, 'models_cache.json'))
  const entries: { slug: string; priority?: number; visibility?: string; is_default?: boolean }[] =
    Array.isArray(cache.models) ? cache.models : []
  const models = entries
    .filter(m => modelId(m?.slug) && (!m.visibility || m.visibility === 'list'))
    .sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default) ||
      (a.priority ?? Infinity) - (b.priority ?? Infinity) || b.slug.localeCompare(a.slug, 'en', { numeric: true }))
    .map(m => m.slug)
  if (models.length) return models
  const config = await readLocal(path.join(dir, 'config.toml'))
  const configured = config.split(/^\s*\[/m, 1)[0].match(/^\s*model\s*=\s*["']([^"']+)["']/m)?.[1]
  return modelId(configured) ? [configured] : []
}

export async function claudeModels(dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')): Promise<string[]> {
  const settings = await readJson(path.join(dir, 'settings.json'))
  if (Array.isArray(settings.availableModels)) return settings.availableModels.filter(modelId)
  const cache = await readJson(process.env.CLAUDE_CONFIG_DIR ? path.join(dir, '.claude.json') : dir + '.json')
  const options: { value: string; disabled?: boolean }[] = Array.isArray(cache.additionalModelOptionsCache)
    ? cache.additionalModelOptionsCache : []
  const available = options.filter(o => !o?.disabled && modelId(o?.value)).map(o => o.value)
  // Aliases resolve to the latest version supported by this Claude installation.
  return [...available, 'opus', 'sonnet', 'haiku', settings.model].filter(modelId)
}

export function parseModelList(id: string, output: string): string[] {
  const lines = stripVTControlCharacters(output).split(/\r?\n/)
  if (id === 'opencode') {
    return lines.map(line => line.trim()).filter(line => line.includes('/') && modelId(line))
  }
  if (id === 'antigravity') {
    const seen = new Set<string>()
    const models: string[] = []
    for (const rawLine of lines) {
      const tabIndex = rawLine.indexOf('\t')
      if (tabIndex <= 0) continue
      const slug = rawLine.slice(0, tabIndex).trim()
      const label = rawLine.slice(tabIndex + 1).trim()
      if (!slug || !label || !modelId(slug) || seen.has(slug)) continue
      seen.add(slug)
      models.push(slug)
    }
    return models
  }
  return []
}

export async function localModels(id: string, help = ''): Promise<string[]> {
  if (id === 'codex') return codexModels()
  if (id === 'claude') return claudeModels()
  if (id === 'copilot') return /['"]auto['"] to let Copilot pick/i.test(help) ? ['auto'] : []
  return []
}

export async function cliModels(
  id: string,
  binary: string,
  help: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = {}
): Promise<string[]> {
  const args = id === 'antigravity' && /(?:^|\n)\s*models\b/.test(help) ? ['models']
    : id === 'opencode' && /\bopencode models\b/.test(help) ? ['models'] : null
  if (!args || signal.aborted) return []
  const shell = /\.(cmd|bat)$/i.test(binary)
  const timeout = id === 'antigravity' ? 20000 : 6000
  return new Promise(resolve => {
    const child = execFile(shell ? '"' + binary + '"' : binary, args, {
      shell,
      signal,
      windowsHide: true,
      timeout,
      encoding: 'utf8',
      cwd: os.homedir(),
      env: { ...process.env, ...env }
    }, (error, stdout) => resolve(error ? [] : parseModelList(id, stdout)))
    child.stdin?.end()
  })
}
