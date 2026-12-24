import { DatabaseSync } from 'node:sqlite'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { envDefault, type ProviderRunner } from './provider-runners'
import type {
  ProviderExternalSession,
  ProviderSessionBackend,
  ProviderSessionCaptureContext,
  ProviderSessionPlan
} from './provider-session-backend'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLI_APP_DATA_DIR = 'antigravity-cli'

const comparablePath = (value: string): string => {
  const normalized = path.resolve(value.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function parseTimestampSeconds(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    return Math.floor(value > 10_000_000_000 ? value / 1000 : value)
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.startsWith('0001-01-01')) return null
  const normalized = trimmed.replace(/(\.\d{3})\d+/, '$1')
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.floor(parsed / 1000)
}

function parseWorkspaceUris(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const paths: string[] = []
  for (const entry of parsed) {
    if (typeof entry !== 'string' || !entry.trim()) continue
    try {
      const url = new URL(entry)
      if (url.protocol !== 'file:') continue
      const localPath = fileURLToPath(url)
      if (localPath) paths.push(localPath)
    } catch {
      // Skip malformed or non-local URIs.
    }
  }
  return paths
}

interface SummaryRow {
  conversation_id?: unknown
  title?: unknown
  preview?: unknown
  last_modified_time?: unknown
  workspace_uris?: unknown
  app_data_dir?: unknown
  parent_conversation_id?: unknown
}

interface AntigravityConversationRecord {
  id: string
  workspacePaths: string[]
  title: string
  createdAt: number
  updatedAt: number
  activityAt: number
}

export class AntigravitySessionBackend implements ProviderSessionBackend {
  label = 'Antigravity Conversation'

  constructor(
    private dataDir: () => string = () => path.join(os.homedir(), '.gemini', 'antigravity-cli')
  ) {}

  async fresh(): Promise<ProviderSessionPlan> {
    // Antigravity CLI allocates its own conversation UUID at runtime.
    return { args: [] }
  }

  resume(id: string | null | undefined, cwd: string): ProviderSessionPlan {
    if (!this.validate(id, cwd)) {
      throw new Error(
        'The saved Antigravity conversation is missing or belongs to another folder. Import the intended conversation or start a new session.'
      )
    }
    return { id: id!, args: ['--conversation', id!] }
  }

  validate(id: string | null | undefined, cwd: string): boolean {
    if (!id || !UUID.test(id)) return false
    const record = this.readById(id)
    if (!record) return false
    const target = comparablePath(cwd)
    return record.workspacePaths.some((workspacePath) => comparablePath(workspacePath) === target)
  }

  capture(context: ProviderSessionCaptureContext): string | null {
    const target = comparablePath(context.cwd)
    const excluded = context.excludeIds
      ? new Set(Array.from(context.excludeIds, (id) => id.toLowerCase()))
      : null
    const startedAtSec =
      typeof context.startedAt === 'number' && Number.isFinite(context.startedAt)
        ? Math.floor(
            context.startedAt > 10_000_000_000 ? context.startedAt / 1000 : context.startedAt
          )
        : null

    const matches = this.readAll().filter((record) => {
      if (excluded?.has(record.id.toLowerCase())) return false
      if (!record.workspacePaths.some((workspacePath) => comparablePath(workspacePath) === target)) {
        return false
      }
      if (startedAtSec !== null && record.activityAt < startedAtSec - 5) {
        return false
      }
      return true
    })

    // Return the UUID only when there is a single unambiguous match.
    return matches.length === 1 ? matches[0].id : null
  }

  discover(): ProviderExternalSession[] {
    return this.readAll()
      .map((record): ProviderExternalSession => ({
        id: record.id,
        cwd: record.workspacePaths[0],
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        model: ''
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  private getConversationsDir(): string | null {
    const dir = path.join(this.dataDir(), 'conversations')
    try {
      const stat = fs.lstatSync(dir)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return null
      return dir
    } catch {
      return null
    }
  }

  private openSummariesDb(): DatabaseSync | null {
    const dbPath = path.join(this.dataDir(), 'conversation_summaries.db')
    try {
      const stat = fs.lstatSync(dbPath)
      if (stat.isSymbolicLink() || !stat.isFile()) return null
      return new DatabaseSync(dbPath, { readOnly: true })
    } catch {
      return null
    }
  }

  private statBackingFiles(conversationsDir: string, id: string): fs.Stats[] {
    const stats: fs.Stats[] = []
    for (const ext of ['.db', '.pb']) {
      const filePath = path.join(conversationsDir, `${id}${ext}`)
      try {
        const stat = fs.lstatSync(filePath)
        if (!stat.isSymbolicLink() && stat.isFile()) {
          stats.push(stat)
        }
      } catch {
        // Backing file not present for this extension.
      }
    }
    return stats
  }

  private toRecord(row: SummaryRow, conversationsDir: string): AntigravityConversationRecord | null {
    const id = typeof row.conversation_id === 'string' ? row.conversation_id : ''
    if (!UUID.test(id)) return null
    if (row.app_data_dir !== CLI_APP_DATA_DIR) return null
    if (typeof row.parent_conversation_id === 'string' && row.parent_conversation_id.trim()) {
      return null
    }
    if (row.parent_conversation_id != null && typeof row.parent_conversation_id !== 'string') {
      return null
    }

    const backingStats = this.statBackingFiles(conversationsDir, id)
    if (backingStats.length === 0) return null

    const workspacePaths = parseWorkspaceUris(row.workspace_uris)
    if (workspacePaths.length === 0) return null

    const fileMtimeSec = Math.max(...backingStats.map((s) => Math.floor(s.mtimeMs / 1000)))
    const validBirths = backingStats
      .map((s) => (Number.isFinite(s.birthtimeMs) && s.birthtimeMs > 0 ? Math.floor(s.birthtimeMs / 1000) : 0))
      .filter((t) => t > 0)
    const fileBirthtimeSec = validBirths.length > 0 ? Math.min(...validBirths) : 0

    const dbUpdatedAt = parseTimestampSeconds(row.last_modified_time)
    const updatedAt = dbUpdatedAt ?? fileMtimeSec
    const createdAt = fileBirthtimeSec > 0 ? Math.min(fileBirthtimeSec, updatedAt) : updatedAt
    const activityAt = dbUpdatedAt ?? (fileMtimeSec || fileBirthtimeSec)

    const primaryCwd = workspacePaths[0]
    const rawTitle = typeof row.title === 'string' ? row.title.trim() : ''
    const rawPreview = typeof row.preview === 'string' ? row.preview.trim() : ''
    const title = rawTitle || rawPreview || path.basename(primaryCwd) || primaryCwd

    return {
      id,
      workspacePaths,
      title,
      createdAt,
      updatedAt,
      activityAt
    }
  }

  private readById(id: string): AntigravityConversationRecord | null {
    const conversationsDir = this.getConversationsDir()
    if (!conversationsDir) return null
    const db = this.openSummariesDb()
    if (!db) return null
    try {
      const row = db
        .prepare(
          `SELECT conversation_id, title, preview, last_modified_time, workspace_uris, app_data_dir, parent_conversation_id
           FROM conversation_summaries
           WHERE conversation_id = ?
             AND app_data_dir = ?
             AND (parent_conversation_id IS NULL OR TRIM(parent_conversation_id) = '')`
        )
        .get(id, CLI_APP_DATA_DIR) as SummaryRow | undefined
      return row ? this.toRecord(row, conversationsDir) : null
    } catch {
      return null
    } finally {
      db.close()
    }
  }

  private readAll(): AntigravityConversationRecord[] {
    const conversationsDir = this.getConversationsDir()
    if (!conversationsDir) return []
    const db = this.openSummariesDb()
    if (!db) return []
    try {
      const rows = db
        .prepare(
          `SELECT conversation_id, title, preview, last_modified_time, workspace_uris, app_data_dir, parent_conversation_id
           FROM conversation_summaries
           WHERE app_data_dir = ?
             AND (parent_conversation_id IS NULL OR TRIM(parent_conversation_id) = '')`
        )
        .all(CLI_APP_DATA_DIR) as SummaryRow[]
      const records: AntigravityConversationRecord[] = []
      for (const row of rows) {
        const record = this.toRecord(row, conversationsDir)
        if (record) records.push(record)
      }
      return records
    } catch {
      return []
    } finally {
      db.close()
    }
  }
}

export class AntigravityRunner implements ProviderRunner {
  id = 'antigravity'
  name = 'Antigravity CLI'
  apiKeyEnv = null
  usesCliModelDefault = true
  capabilities = {
    supportsMcpConfig: false,
    supportsModelOverride: true,
    supportsRemoteControl: false,
    supportsSystemPrompt: false
  }
  fallbackModels: string[] = []
  sessionBackend = new AntigravitySessionBackend()

  resolveBinary(): string {
    const home = os.homedir()
    const pathNames = process.platform === 'win32' ? ['agy.exe'] : ['agy']
    const pathCandidates = (process.env.PATH || '')
      .split(path.delimiter)
      .filter(Boolean)
      .flatMap((directory) =>
        pathNames.map((name) => path.join(directory.replace(/^"|"$/g, ''), name))
      )
    const defaultCandidates =
      process.platform === 'win32'
        ? [
            path.join(
              process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
              'agy',
              'bin',
              'agy.exe'
            ),
            path.join(home, '.local', 'bin', 'agy.exe')
          ]
        : [
            path.join(home, '.local', 'bin', 'agy'),
            '/opt/homebrew/bin/agy',
            '/usr/local/bin/agy'
          ]

    const found = [...pathCandidates, ...defaultCandidates].find((candidate) => {
      try {
        return fs.statSync(candidate).isFile()
      } catch {
        return false
      }
    })

    if (!found) return 'agy'
    try {
      return fs.realpathSync(found)
    } catch {
      return found
    }
  }

  getArgs(data: Parameters<ProviderRunner['getArgs']>[0]): string[] {
    const args: string[] = []
    if (data.bypassPermissions) args.push('--dangerously-skip-permissions')
    if (data.model?.trim()) args.push('--model', data.model.trim())
    if (data.mission) args.push('-p', data.mission)
    // History selection is owned by sessionBackend, never --continue or -c.
    return args
  }

  getEnv(_id: string, options?: { skipUpdateChecks?: boolean }): Record<string, string> {
    return {
      ...(options?.skipUpdateChecks !== false ? envDefault('AGY_CLI_DISABLE_AUTO_UPDATE', 'true') : {})
    }
  }
}
