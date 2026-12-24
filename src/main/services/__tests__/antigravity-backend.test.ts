import { DatabaseSync } from 'node:sqlite'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityRunner, AntigravitySessionBackend } from '../antigravity-backend'
import {
  DEPRECATED_PROVIDER_IDS,
  findProviderRunner,
  getProviderRunners,
  isDeprecatedProvider,
  requireProviderRunner
} from '../provider-runners'

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'
const UUID_3 = '33333333-3333-4333-8333-333333333333'
const UUID_4 = '44444444-4444-4444-8444-444444444444'
const UUID_5 = '55555555-5555-4555-8555-555555555555'

let root: string
let dataDir: string
let cwd: string
let otherCwd: string
let backend: AntigravitySessionBackend

interface FixtureRow {
  conversation_id: string
  title?: string | null
  preview?: string | null
  last_modified_time?: string | null
  workspace_uris?: string | null
  app_data_dir?: string | null
  parent_conversation_id?: string | null
}

function createSummaryDb(rows: FixtureRow[] = []) {
  const dbPath = path.join(dataDir, 'conversation_summaries.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        last_modified_time TEXT,
        workspace_uris TEXT,
        app_data_dir TEXT,
        parent_conversation_id TEXT
      )
    `)
    const insert = db.prepare(`
      INSERT OR REPLACE INTO conversation_summaries (
        conversation_id, title, preview, last_modified_time, workspace_uris, app_data_dir, parent_conversation_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    for (const row of rows) {
      insert.run(
        row.conversation_id,
        row.title ?? '',
        row.preview ?? '',
        row.last_modified_time ?? '2026-12-15 12:00:00+00:00',
        row.workspace_uris ?? JSON.stringify([pathToFileURL(cwd).href]),
        row.app_data_dir === undefined ? 'antigravity-cli' : row.app_data_dir,
        row.parent_conversation_id ?? null
      )
    }
  } finally {
    db.close()
  }
}

function createBackingFile(id: string, ext: '.pb' | '.db' = '.pb', mtimeSec?: number): string {
  const conversationsDir = path.join(dataDir, 'conversations')
  fs.mkdirSync(conversationsDir, { recursive: true })
  const filePath = path.join(conversationsDir, `${id}${ext}`)
  fs.writeFileSync(filePath, 'conversation-data')
  if (mtimeSec !== undefined) {
    const date = new Date(mtimeSec * 1000)
    fs.utimesSync(filePath, date, date)
  }
  return filePath
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sorcerer-agy-test-'))
  dataDir = path.join(root, 'antigravity-cli')
  cwd = path.join(root, 'project with spaces')
  otherCwd = path.join(root, 'other-project')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(otherCwd, { recursive: true })
  backend = new AntigravitySessionBackend(() => dataDir)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('AntigravitySessionBackend', () => {
  it('plans fresh sessions without pre-allocating a conversation ID', async () => {
    expect(backend.label).toBe('Antigravity Conversation')
    expect(await backend.fresh()).toEqual({ args: [] })
  })

  it('validates and resumes exact CLI conversations including spaces in workspace URIs', () => {
    createSummaryDb([
      {
        conversation_id: UUID_1,
        title: 'Main CLI Session',
        workspace_uris: JSON.stringify([pathToFileURL(cwd).href])
      },
      {
        conversation_id: UUID_2,
        title: 'Multi-folder Session',
        workspace_uris: JSON.stringify([pathToFileURL(otherCwd).href, pathToFileURL(cwd).href])
      }
    ])
    createBackingFile(UUID_1, '.pb')
    createBackingFile(UUID_2, '.db')

    expect(backend.validate(UUID_1, cwd)).toBe(true)
    expect(backend.validate(UUID_2, cwd)).toBe(true)
    expect(backend.resume(UUID_1, cwd)).toEqual({ id: UUID_1, args: ['--conversation', UUID_1] })
    expect(backend.validate(UUID_1, otherCwd)).toBe(false)

    if (process.platform === 'win32') {
      expect(backend.validate(UUID_1, cwd.toUpperCase())).toBe(true)
    }

    expect(() => backend.resume(UUID_1, otherCwd)).toThrow(
      'The saved Antigravity conversation is missing or belongs to another folder. Import the intended conversation or start a new session.'
    )
    expect(() => backend.resume(null, cwd)).toThrow('missing or belongs to another folder')
    expect(backend.validate('../escape', cwd)).toBe(false)
    expect(backend.validate(UUID_1.slice(0, 8), cwd)).toBe(false)
  })

  it('rejects Desktop App rows, subagent rows, missing backing files, and invalid URIs', () => {
    createSummaryDb([
      {
        conversation_id: UUID_1,
        app_data_dir: 'antigravity'
      },
      {
        conversation_id: UUID_2,
        parent_conversation_id: UUID_1
      },
      {
        conversation_id: UUID_3
      },
      {
        conversation_id: UUID_4,
        workspace_uris: JSON.stringify(['https://example.com/not-a-file'])
      },
      {
        conversation_id: UUID_5,
        workspace_uris: 'not-json'
      }
    ])
    createBackingFile(UUID_1, '.pb')
    createBackingFile(UUID_2, '.pb')
    // UUID_3 deliberately has no backing file
    createBackingFile(UUID_4, '.pb')
    createBackingFile(UUID_5, '.pb')

    expect(backend.validate(UUID_1, cwd)).toBe(false)
    expect(backend.validate(UUID_2, cwd)).toBe(false)
    expect(backend.validate(UUID_3, cwd)).toBe(false)
    expect(backend.validate(UUID_4, cwd)).toBe(false)
    expect(backend.validate(UUID_5, cwd)).toBe(false)
    expect(backend.discover()).toEqual([])
  })

  it('rejects symlinked backing files and symlinked conversations directories', () => {
    createSummaryDb([{ conversation_id: UUID_1 }])
    const externalFile = path.join(root, 'outside.pb')
    fs.writeFileSync(externalFile, 'outside')
    const conversationsDir = path.join(dataDir, 'conversations')
    fs.mkdirSync(conversationsDir, { recursive: true })

    let createdFileSymlink = false
    try {
      fs.symlinkSync(externalFile, path.join(conversationsDir, `${UUID_1}.pb`), 'file')
      createdFileSymlink = true
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }
    if (createdFileSymlink) {
      expect(backend.validate(UUID_1, cwd)).toBe(false)
      expect(backend.discover()).toEqual([])
    }

    // Junctions work without elevated privileges on Windows and symlinks work on POSIX.
    fs.rmSync(conversationsDir, { recursive: true, force: true })
    const externalDir = path.join(root, 'outside-conversations')
    fs.mkdirSync(externalDir, { recursive: true })
    fs.writeFileSync(path.join(externalDir, `${UUID_1}.pb`), 'outside')
    fs.symlinkSync(
      externalDir,
      conversationsDir,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    expect(backend.validate(UUID_1, cwd)).toBe(false)
    expect(backend.capture({ cwd })).toBeNull()
    expect(backend.discover()).toEqual([])
  })

  it('handles missing, corrupt, and schema-incompatible databases without throwing', () => {
    // Missing DB
    expect(backend.validate(UUID_1, cwd)).toBe(false)
    expect(backend.capture({ cwd })).toBeNull()
    expect(backend.discover()).toEqual([])

    // Corrupt DB
    createBackingFile(UUID_1, '.pb')
    fs.writeFileSync(path.join(dataDir, 'conversation_summaries.db'), 'not a sqlite file')
    expect(backend.validate(UUID_1, cwd)).toBe(false)
    expect(backend.capture({ cwd })).toBeNull()
    expect(backend.discover()).toEqual([])

    // Missing table/columns
    fs.unlinkSync(path.join(dataDir, 'conversation_summaries.db'))
    const db = new DatabaseSync(path.join(dataDir, 'conversation_summaries.db'))
    try {
      db.exec('CREATE TABLE other_table (id TEXT)')
    } finally {
      db.close()
    }
    expect(backend.validate(UUID_1, cwd)).toBe(false)
    expect(backend.capture({ cwd })).toBeNull()
    expect(backend.discover()).toEqual([])
  })

  it('captures only a single unambiguous conversation and respects startedAt, excludeIds, and 0001-01-01 fallback', () => {
    const nowSec = Math.floor(Date.now() / 1000)
    const oldSec = nowSec - 3600

    // 0 matches initially
    createSummaryDb([])
    expect(backend.capture({ cwd, startedAt: nowSec })).toBeNull()

    // Exact single match with 0001-01-01 timestamp falling back to file mtime
    createSummaryDb([
      {
        conversation_id: UUID_1,
        last_modified_time: '0001-01-01 00:00:00+00:00'
      },
      {
        // Stale conversation with 0001-01-01 and old file mtime should be excluded by startedAt
        conversation_id: UUID_2,
        last_modified_time: '0001-01-01 00:00:00+00:00'
      },
      {
        // Desktop app row in same cwd should be ignored
        conversation_id: UUID_3,
        app_data_dir: 'antigravity',
        last_modified_time: new Date(nowSec * 1000).toISOString()
      },
      {
        // Subagent row in same cwd should be ignored
        conversation_id: UUID_4,
        parent_conversation_id: UUID_1,
        last_modified_time: new Date(nowSec * 1000).toISOString()
      },
      {
        // Other folder should be ignored
        conversation_id: UUID_5,
        workspace_uris: JSON.stringify([pathToFileURL(otherCwd).href]),
        last_modified_time: new Date(nowSec * 1000).toISOString()
      }
    ])
    createBackingFile(UUID_1, '.pb', nowSec)
    createBackingFile(UUID_2, '.pb', oldSec)
    createBackingFile(UUID_3, '.pb', nowSec)
    createBackingFile(UUID_4, '.pb', nowSec)
    createBackingFile(UUID_5, '.pb', nowSec)

    expect(backend.capture({ cwd, startedAt: nowSec })).toBe(UUID_1)

    // Ambiguous: 2 valid recent candidates -> never guess, return null
    createBackingFile(UUID_2, '.pb', nowSec)
    expect(backend.capture({ cwd, startedAt: nowSec })).toBeNull()

    // Disambiguated via excludeIds -> returns remaining match
    expect(backend.capture({ cwd, startedAt: nowSec, excludeIds: new Set([UUID_1]) })).toBe(UUID_2)

    // Excluding both -> returns null
    expect(
      backend.capture({ cwd, startedAt: nowSec, excludeIds: new Set([UUID_1, UUID_2]) })
    ).toBeNull()
  })

  it('discovers valid CLI conversations sorted by updatedAt descending with title and timestamp fallbacks', () => {
    const fileFallbackSec = 1_760_000_000
    createSummaryDb([
      {
        conversation_id: UUID_1,
        title: '  Named Conversation  ',
        preview: 'Fallback preview',
        last_modified_time: '2026-12-15 14:00:00+00:00',
        workspace_uris: JSON.stringify([pathToFileURL(cwd).href])
      },
      {
        conversation_id: UUID_2,
        title: '   ',
        preview: '  Preview Title  ',
        last_modified_time: '2026-12-15 12:00:00+00:00',
        workspace_uris: JSON.stringify([pathToFileURL(otherCwd).href])
      },
      {
        conversation_id: UUID_3,
        title: '',
        preview: '',
        last_modified_time: '0001-01-01 00:00:00+00:00',
        workspace_uris: JSON.stringify([pathToFileURL(cwd).href])
      },
      {
        conversation_id: UUID_4,
        title: 'Desktop Only',
        app_data_dir: 'antigravity',
        last_modified_time: '2026-12-15 16:00:00+00:00'
      },
      {
        conversation_id: UUID_5,
        title: 'Subagent',
        parent_conversation_id: UUID_1,
        last_modified_time: '2026-12-15 16:00:00+00:00'
      }
    ])
    createBackingFile(UUID_1, '.pb')
    createBackingFile(UUID_2, '.db')
    createBackingFile(UUID_3, '.pb', fileFallbackSec)
    createBackingFile(UUID_4, '.pb')
    createBackingFile(UUID_5, '.pb')

    const sessions = backend.discover()
    expect(sessions).toHaveLength(3)
    expect(sessions.map((s) => s.id)).toEqual([UUID_1, UUID_2, UUID_3])
    expect(sessions[0]).toMatchObject({
      id: UUID_1,
      cwd,
      title: 'Named Conversation',
      updatedAt: Math.floor(Date.parse('2026-12-15T14:00:00Z') / 1000),
      model: ''
    })
    expect(sessions[1]).toMatchObject({
      id: UUID_2,
      cwd: otherCwd,
      title: 'Preview Title',
      updatedAt: Math.floor(Date.parse('2026-12-15T12:00:00Z') / 1000),
      model: ''
    })
    expect(sessions[2]).toMatchObject({
      id: UUID_3,
      cwd,
      title: 'project with spaces',
      updatedAt: fileFallbackSec,
      model: ''
    })
    expect(sessions[2].createdAt).toBeGreaterThan(0)
    expect(sessions[2].createdAt).toBeLessThanOrEqual(sessions[2].updatedAt)
  })
})

describe('AntigravityRunner and provider deprecation', () => {
  it('exposes Antigravity capabilities, args, env, and stateless binary resolution', () => {
    const runner = new AntigravityRunner()
    expect(runner.id).toBe('antigravity')
    expect(runner.name).toBe('Antigravity CLI')
    expect(runner.apiKeyEnv).toBeNull()
    expect(runner.usesCliModelDefault).toBe(true)
    expect(runner.fallbackModels).toEqual([])
    expect(runner.capabilities).toEqual({
      supportsMcpConfig: false,
      supportsModelOverride: true,
      supportsRemoteControl: false,
      supportsSystemPrompt: false
    })
    vi.stubEnv('AGY_CLI_DISABLE_AUTO_UPDATE', '')
    delete process.env.AGY_CLI_DISABLE_AUTO_UPDATE
    expect(runner.getEnv('session-1')).toEqual({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' })
    expect(runner.getEnv('session-1', { skipUpdateChecks: false })).toEqual({})
    vi.stubEnv('AGY_CLI_DISABLE_AUTO_UPDATE', 'false')
    expect(runner.getEnv('session-1')).toEqual({})
    vi.unstubAllEnvs()

    expect(runner.getArgs({ hasHistory: true })).toEqual([])
    expect(
      runner.getArgs({
        bypassPermissions: true,
        model: '  gemini-4-neon-high  ',
        mission: 'Audit tests',
        hasHistory: true
      })
    ).toEqual(['--dangerously-skip-permissions', '--model', 'gemini-4-neon-high', '-p', 'Audit tests'])

    // Binary resolution: PATH first, then default install location, never caching missing paths
    const emptyDir = path.join(root, 'empty-bin')
    fs.mkdirSync(emptyDir, { recursive: true })
    vi.stubEnv('PATH', emptyDir)
    vi.stubEnv('LOCALAPPDATA', path.join(root, 'local-app-data'))
    vi.spyOn(os, 'homedir').mockReturnValue(path.join(root, 'fake-home'))
    if (process.platform === 'win32') {
      expect(runner.resolveBinary()).toBe('agy')
    }

    const pathBinDir = path.join(root, 'path-bin')
    fs.mkdirSync(pathBinDir, { recursive: true })
    const binName = process.platform === 'win32' ? 'agy.exe' : 'agy'
    const pathBin = path.join(pathBinDir, binName)
    fs.writeFileSync(pathBin, '')
    vi.stubEnv('PATH', pathBinDir)
    expect(runner.resolveBinary()).toBe(fs.realpathSync(pathBin))

    // Falls back to default install directory when removed from PATH
    vi.stubEnv('PATH', emptyDir)
    const defaultBin =
      process.platform === 'win32'
        ? path.join(root, 'local-app-data', 'agy', 'bin', 'agy.exe')
        : path.join(root, 'fake-home', '.local', 'bin', 'agy')
    fs.mkdirSync(path.dirname(defaultBin), { recursive: true })
    fs.writeFileSync(defaultBin, '')
    expect(runner.resolveBinary()).toBe(fs.realpathSync(defaultBin))
  })

  it('registers Antigravity CLI in place of deprecated Gemini CLI', () => {
    const ids = getProviderRunners().map((r) => r.id)
    expect(ids).toEqual(['claude', 'antigravity', 'codex', 'opencode', 'copilot'])
    expect(DEPRECATED_PROVIDER_IDS.has('gemini')).toBe(true)
    expect(isDeprecatedProvider('gemini')).toBe(true)
    expect(isDeprecatedProvider('antigravity')).toBe(false)
    expect(isDeprecatedProvider(null)).toBe(false)
    expect(isDeprecatedProvider(undefined)).toBe(false)

    expect(findProviderRunner('antigravity')).toBeInstanceOf(AntigravityRunner)
    expect(findProviderRunner('gemini')).toBeUndefined()
    expect(requireProviderRunner('antigravity')).toBeInstanceOf(AntigravityRunner)
    expect(() => requireProviderRunner('gemini')).toThrow(
      'Gemini CLI has been deprecated in Sorcerer. Create a new session with Antigravity CLI instead.'
    )
    expect(() => requireProviderRunner('unknown-provider')).toThrow(
      'Provider "unknown-provider" is not supported in this version of Sorcerer.'
    )
  })
})
