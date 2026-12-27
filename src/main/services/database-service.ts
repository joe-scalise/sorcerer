import initSqlJs, { Database as SqlJsDatabase } from 'sql.js'
import { v4 as uuidv4 } from 'uuid'
import { createHash } from 'node:crypto'
import path from 'path'
import fs from 'fs'
import { getSorcererDataDir } from './data-dir'
import { projectPathKey } from './project-path'
import { validateInboxInput, type InboxItem, type InboxCreateInput, type InboxUpdateInput } from '../../shared/inbox'
import {
  computeNotepadContentHash,
  validateNotepadInput,
  type NotepadCreateInput,
  type NotepadNote,
  type NotepadSyncStatus,
  type NotepadUpdateInput
} from '../../shared/notepad'

export interface MobileDeviceRecord {
  id: string
  name: string
  platform: string | null
  appVersion: string | null
  scopes: string[]
  createdAt: number
  lastSeenAt: number | null
  revokedAt: number | null
}

export interface MobileDeviceCredentialRecord extends MobileDeviceRecord {
  tokenHash: string
}

export interface CreateMobileDeviceInput {
  id: string
  name: string
  tokenHash: string
  platform?: string | null
  appVersion?: string | null
  scopes: string[]
  createdAt: number
}

// Remember an intentionally detached checkout without retaining the session
// name, CLI thread ID, or the path itself in the recovery exclusion.
function worktreeKey(folder: string): string {
  return createHash('sha256').update(projectPathKey(folder)).digest('hex')
}

export class DatabaseService {
  private db: SqlJsDatabase | null = null
  private sql: Awaited<ReturnType<typeof initSqlJs>> | null = null
  private dbPath: string
  private ready: Promise<void>

  constructor(options: { recoverOnStartup?: boolean } = {}) {
    const dbDir = getSorcererDataDir()
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true })
    }
    this.dbPath = path.join(dbDir, 'sorcerer.db')
    this.ready = this.init(options.recoverOnStartup ?? false)
  }

  private async init(recoverOnStartup: boolean): Promise<void> {
    // Locate the sql.js WASM binary - resolve from the module itself
    const sqlJsDir = path.dirname(require.resolve('sql.js'))
    const wasmPath = path.join(sqlJsDir, 'sql-wasm.wasm')
    const SQL = await initSqlJs({
      locateFile: () => wasmPath
    })
    this.sql = SQL

    let buffer: Buffer | undefined
    try {
      buffer = await fs.promises.readFile(this.dbPath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.db = new SQL.Database(buffer)
    try {
      this.db.run('PRAGMA foreign_keys = ON;')
      const schemaVersion = () => this.db!.exec('PRAGMA schema_version')[0].values[0][0]
      const originalVersion = schemaVersion()
      this.runMigrations()
      if (recoverOnStartup) this.recoverStartupState()
      const rowsChanged = this.db.exec('SELECT total_changes()')[0].values[0][0]
      if (originalVersion !== schemaVersion() || rowsChanged) this.save()
    } catch (error) {
      // Never flush partially migrated or recovered state on shutdown.
      this.db.close()
      this.db = null
      throw error
    }
  }

  async ensureReady(): Promise<void> {
    await this.ready
  }

  private getDefaultProviderFallback(): string {
    return this.getSetting('defaultProvider') || 'claude'
  }

  private runMigrations(): void {
    if (!this.db) return

    this.db.run(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        setup_script TEXT,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        branch TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        parent_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        team_name TEXT,
        pid INTEGER,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        archived_at INTEGER
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS detached_worktrees (
        path_key TEXT PRIMARY KEY
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT DEFAULT '',
        system_prompt TEXT DEFAULT '',
        mcp_config TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'idle',
        pid INTEGER,
        team_name TEXT,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS quick_notes (
        id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL,
        parent_type TEXT NOT NULL,
        content TEXT DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
    `)

    this.db.run(`
      CREATE TABLE IF NOT EXISTS inbox_items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'archived')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `)

    try { this.db.run('ALTER TABLE inbox_items ADD COLUMN sort_order INTEGER') } catch { /* already migrated */ }

    // sql.js export resets connection pragmas, so preserve captures even if
    // foreign-key enforcement is currently disabled by a previous snapshot.
    this.db.run(`
      CREATE TRIGGER IF NOT EXISTS inbox_keep_on_project_delete
      BEFORE DELETE ON projects BEGIN
        UPDATE inbox_items SET project_id = NULL WHERE project_id = OLD.id;
      END;
    `)

    // Standalone human-owned notes with tombstone/revision fields for future cloud sync.
    this.db.run(`
      CREATE TABLE IF NOT EXISTS notepad_notes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER,
        revision INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL DEFAULT '',
        sync_status TEXT NOT NULL DEFAULT 'local' CHECK (sync_status IN ('local', 'pending', 'synced', 'conflict')),
        remote_id TEXT,
        last_synced_at INTEGER
      );
    `)
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_notepad_notes_active
      ON notepad_notes(deleted_at, pinned, updated_at);
    `)

    // Add sort_order column to projects (idempotent migration)
    try {
      this.db.run(`ALTER TABLE projects ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0`)
      // Backfill existing projects: newest first (matching previous created_at DESC order)
      const existing = this.db.prepare('SELECT id FROM projects ORDER BY created_at DESC')
      let idx = 0
      while (existing.step()) {
        const row = existing.getAsObject() as { id: string }
        this.db.run('UPDATE projects SET sort_order = ? WHERE id = ?', [idx, row.id])
        idx++
      }
      existing.free()
    } catch { /* column already exists */ }

    // Add type column to sessions (idempotent migration)
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN type TEXT NOT NULL DEFAULT 'session'`)
    } catch { /* column already exists */ }

    // Add bypass_permissions column to sessions and agents (idempotent migration)
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN bypass_permissions INTEGER NOT NULL DEFAULT 1`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN bypass_permissions INTEGER NOT NULL DEFAULT 1`)
    } catch { /* column already exists */ }

    // Add remote_control column to sessions and agents (idempotent migration)
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN remote_control INTEGER NOT NULL DEFAULT 0`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN remote_control INTEGER NOT NULL DEFAULT 0`)
    } catch { /* column already exists */ }

    // Add provider and model columns to sessions and agents (idempotent migration)
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN model TEXT DEFAULT ''`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN model TEXT DEFAULT ''`)
    } catch { /* column already exists */ }

    // Project groups table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS project_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
    `)

    // Add group_id column to projects (idempotent migration)
    try {
      this.db.run(`ALTER TABLE projects ADD COLUMN group_id TEXT REFERENCES project_groups(id) ON DELETE SET NULL`)
    } catch { /* column already exists */ }

    // Agent groups table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS agent_groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0
      );
    `)

    // Add group_id column to agents (idempotent migration)
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN group_id TEXT REFERENCES agent_groups(id) ON DELETE SET NULL`)
    } catch { /* column already exists */ }

    // Autonomous agent columns (idempotent migrations)
    try { this.db.run(`ALTER TABLE agents ADD COLUMN mission TEXT DEFAULT ''`) } catch { /* exists */ }
    try { this.db.run(`ALTER TABLE agents ADD COLUMN auto_start INTEGER NOT NULL DEFAULT 0`) } catch { /* exists */ }
    try { this.db.run(`ALTER TABLE agents ADD COLUMN auto_restart INTEGER NOT NULL DEFAULT 0`) } catch { /* exists */ }
    try { this.db.run(`ALTER TABLE agents ADD COLUMN restart_delay INTEGER NOT NULL DEFAULT 30`) } catch { /* exists */ }
    try { this.db.run(`ALTER TABLE agents ADD COLUMN max_restarts INTEGER NOT NULL DEFAULT 10`) } catch { /* exists */ }
    // Schedule: cron-like interval in minutes (0 = disabled, >0 = run every N minutes)
    try { this.db.run(`ALTER TABLE agents ADD COLUMN schedule_minutes INTEGER NOT NULL DEFAULT 0`) } catch { /* exists */ }
    try { this.db.run(`ALTER TABLE agents ADD COLUMN last_run_at INTEGER`) } catch { /* exists */ }

    // Agent run log — stores output from each scheduled/autonomous run
    this.db.run(`
      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        output TEXT NOT NULL,
        exit_code INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0
      );
    `)

    // Add claude_session_id column to sessions (idempotent migration)
    // Pins each Sorcerer session to a specific Claude Code conversation to prevent
    // cross-contamination when multiple sessions share the same working directory.
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN claude_session_id TEXT`)
    } catch { /* column already exists */ }

    // Add provider_session_id column to sessions (idempotent migration)
    // Stores provider-native resume IDs such as Codex thread UUIDs.
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN provider_session_id TEXT`)
    } catch { /* column already exists */ }

    // Provider-native identity for experimental Agent histories.
    try {
      this.db.run(`ALTER TABLE agents ADD COLUMN provider_session_id TEXT`)
    } catch { /* column already exists */ }

    // Track when the current/last session run started
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN started_at INTEGER`)
    } catch { /* column already exists */ }

    // Structured provider resume metadata
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN provider_session_captured_at INTEGER`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN provider_session_validated_at INTEGER`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN provider_session_source TEXT`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN resume_status TEXT`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN resume_reason TEXT`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN last_output_tail TEXT`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN last_exit_code INTEGER`)
    } catch { /* column already exists */ }
    try {
      this.db.run(`ALTER TABLE sessions ADD COLUMN last_exited_at INTEGER`)
    } catch { /* column already exists */ }

    // Briefing archive table
    this.db.run(`
      CREATE TABLE IF NOT EXISTS briefings (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
    `)

    // Paired mobile devices. Raw bearer tokens are never persisted; only their
    // SHA-256 hashes are stored so a copied database cannot be used to connect.
    this.db.run(`
      CREATE TABLE IF NOT EXISTS mobile_devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        platform TEXT,
        app_version TEXT,
        scopes TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        revoked_at INTEGER
      );
    `)
    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_mobile_devices_token_hash
      ON mobile_devices(token_hash);
    `)

  }

  private recoverStartupState(): void {
    if (!this.db) return
    // PTYs from the previous process are gone. Recover all rows in memory,
    // then atomically persist them with migrations before exposing the database.
    this.db.run("UPDATE sessions SET status = 'idle', pid = NULL WHERE status = 'active'")
    this.db.run("UPDATE agents SET status = 'idle', pid = NULL WHERE status = 'active'")
    this.db.run("DELETE FROM sessions WHERE type = 'quick-terminal' AND status = 'idle'")
    if (!this.getSetting('teamLinkCleanupDone')) {
      this.db.run("UPDATE sessions SET team_name = NULL WHERE team_name != ''")
      this.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('teamLinkCleanupDone', '1')")
    }
  }

  // Briefing archive operations
  saveBriefing(id: string, content: string, provider: string, model: string): void {
    if (!this.db) return
    this.db.run(
      'INSERT INTO briefings (id, content, provider, model) VALUES (?, ?, ?, ?)',
      [id, content, provider, model]
    )
    this.save()
  }

  listBriefings(limit: number = 20): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM briefings ORDER BY created_at DESC LIMIT ?')
    stmt.bind([limit])
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  deleteBriefing(id: string): void {
    if (!this.db) return
    this.db.run('DELETE FROM briefings WHERE id = ?', [id])
    this.save()
  }

  private save(): void {
    if (!this.db) return
    // Export before touching disk, then replace the live file only after the
    // complete snapshot has been flushed. A failed save must not truncate the
    // last readable database. Keeping the temporary file beside it ensures the
    // rename stays on one filesystem.
    // sql.js closes and reopens its connection during export, resetting PRAGMAs.
    // Restore foreign-key enforcement before any subsequent writes.
    let data: Uint8Array
    try {
      data = this.db.export()
    } finally {
      this.db.run('PRAGMA foreign_keys = ON;')
    }
    const temporaryPath = `${this.dbPath}.${uuidv4()}.tmp`
    let descriptor: number | undefined
    let created = false
    let replaced = false
    try {
      descriptor = fs.openSync(temporaryPath, 'wx', 0o600)
      created = true
      fs.writeFileSync(descriptor, data)
      fs.fsyncSync(descriptor)
      fs.closeSync(descriptor)
      descriptor = undefined
      // Close before replacing for Windows. Never remove the destination as a
      // fallback: a sharing violation should leave the old snapshot intact.
      fs.renameSync(temporaryPath, this.dbPath)
      replaced = true
    } finally {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor) } catch { /* preserve the save error */ }
      }
      if (created && !replaced) {
        try { fs.unlinkSync(temporaryPath) } catch { /* preserve the save error */ }
      }
    }
  }

  // Project operations
  listProjects(): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM projects ORDER BY sort_order ASC')
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  getProject(id: string): any | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT * FROM projects WHERE id = ?')
    stmt.bind([id])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  addProject(id: string, name: string, projectPath: string): any {
    if (!this.db) throw new Error('Database not initialized')
    // Shift all existing projects down to make room at position 0
    this.db.run('UPDATE projects SET sort_order = sort_order + 1')
    this.db.run('INSERT INTO projects (id, name, path, sort_order) VALUES (?, ?, ?, 0)', [id, name, projectPath])
    this.save()
    return this.getProject(id)
  }

  updateProject(id: string, updates: { name?: string; setup_script?: string | null; group_id?: string | null }): any {
    if (!this.db) return undefined
    const setClauses: string[] = []
    const values: any[] = []

    if (updates.name !== undefined) {
      setClauses.push('name = ?')
      values.push(updates.name)
    }
    if (updates.setup_script !== undefined) {
      setClauses.push('setup_script = ?')
      values.push(updates.setup_script)
    }
    if (updates.group_id !== undefined) {
      setClauses.push('group_id = ?')
      values.push(updates.group_id)
    }

    if (setClauses.length > 0) {
      values.push(id)
      this.db.run(`UPDATE projects SET ${setClauses.join(', ')} WHERE id = ?`, values)
      this.save()
    }

    return this.getProject(id)
  }

  reorderProjects(projectIds: string[]): void {
    if (!this.db) return
    for (let i = 0; i < projectIds.length; i++) {
      this.db.run('UPDATE projects SET sort_order = ? WHERE id = ?', [i, projectIds[i]])
    }
    this.save()
  }

  removeProject(id: string): void {
    if (!this.db) return
    this.db.run('DELETE FROM projects WHERE id = ?', [id])
    this.save()
  }

  // Project group operations
  listProjectGroups(): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM project_groups ORDER BY sort_order ASC')
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  addProjectGroup(id: string, name: string): any {
    if (!this.db) throw new Error('Database not initialized')
    // Get next sort_order
    const stmt = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM project_groups')
    stmt.step()
    const nextOrder = (stmt.getAsObject() as { next_order: number }).next_order
    stmt.free()
    this.db.run('INSERT INTO project_groups (id, name, sort_order) VALUES (?, ?, ?)', [id, name, nextOrder])
    this.save()
    return { id, name, sort_order: nextOrder }
  }

  updateProjectGroup(id: string, updates: { name?: string }): any {
    if (!this.db) return undefined
    if (updates.name !== undefined) {
      this.db.run('UPDATE project_groups SET name = ? WHERE id = ?', [updates.name, id])
      this.save()
    }
    const stmt = this.db.prepare('SELECT * FROM project_groups WHERE id = ?')
    stmt.bind([id])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  removeProjectGroup(id: string): void {
    if (!this.db) return
    // Ungroup projects in this group (set group_id to null)
    this.db.run('UPDATE projects SET group_id = NULL WHERE group_id = ?', [id])
    this.db.run('DELETE FROM project_groups WHERE id = ?', [id])
    this.save()
  }

  reorderProjectGroups(groupIds: string[]): void {
    if (!this.db) return
    for (let i = 0; i < groupIds.length; i++) {
      this.db.run('UPDATE project_groups SET sort_order = ? WHERE id = ?', [i, groupIds[i]])
    }
    this.save()
  }

  // Session operations
  listSessions(projectId?: string): any[] {
    if (!this.db) return []
    const query = projectId
      ? 'SELECT * FROM sessions WHERE project_id = ? ORDER BY created_at DESC'
      : 'SELECT * FROM sessions ORDER BY created_at DESC'
    const stmt = this.db.prepare(query)
    if (projectId) stmt.bind([projectId])
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  hasAttachedTerminals(sessionId: string): boolean {
    if (!this.db) throw new Error('Cannot check attached terminals while the database is closed.')
    const stmt = this.db.prepare("SELECT 1 FROM sessions WHERE parent_session_id = ? AND status != 'deleted' LIMIT 1")
    try {
      stmt.bind([sessionId])
      return stmt.step()
    } finally {
      stmt.free()
    }
  }

  getSession(id: string): any | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT * FROM sessions WHERE id = ?')
    stmt.bind([id])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  addSession(data: {
    id: string
    project_id: string
    name: string
    branch: string
    worktree_path: string
    type?: 'session' | 'quick-terminal'
    team_name?: string
    parent_session_id?: string
    bypass_permissions?: number
    remote_control?: number
    status?: string
    claude_session_id?: string
    provider_session_id?: string
    started_at?: number
    provider_session_captured_at?: number | null
    provider_session_validated_at?: number | null
    provider_session_source?: string | null
    resume_status?: string | null
    resume_reason?: string | null
    provider?: string
    model?: string
  }, options?: { createdWorktree: boolean }): any {
    if (!this.db) throw new Error('Database not initialized')
    this.db.run(
      `INSERT INTO sessions (id, project_id, name, branch, worktree_path, status, type, team_name, parent_session_id, bypass_permissions, remote_control, claude_session_id, provider_session_id, started_at, provider_session_captured_at, provider_session_validated_at, provider_session_source, resume_status, resume_reason, provider, model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.id, data.project_id, data.name, data.branch, data.worktree_path,
       data.status || 'active',
       data.type || 'session', data.team_name || null, data.parent_session_id || null,
       data.bypass_permissions ?? 1, data.remote_control ?? 0, data.claude_session_id || null, data.provider_session_id || null, data.started_at ?? null,
       data.provider_session_captured_at ?? null, data.provider_session_validated_at ?? null, data.provider_session_source ?? null, data.resume_status ?? null, data.resume_reason ?? null,
       data.provider || this.getDefaultProviderFallback(), data.model || '']
    )
    // A CLI import can register the folder as a second, direct project.
    // Only a newly created checkout should re-enable automatic recovery.
    if (options?.createdWorktree) {
      this.db.run('DELETE FROM detached_worktrees WHERE path_key = ?', [worktreeKey(data.worktree_path)])
    }
    this.save()
    return this.getSession(data.id)
  }

  updateSession(id: string, updates: Partial<{
    name: string
    status: string
    pid: number | null
    team_name: string | null
    archived_at: number | null
    remote_control: number
    claude_session_id: string
    provider_session_id: string | null
    started_at: number | null
    provider_session_captured_at: number | null
    provider_session_validated_at: number | null
    provider_session_source: string | null
    resume_status: string | null
    resume_reason: string | null
    last_output_tail: string | null
    last_exit_code: number | null
    last_exited_at: number | null
    provider: string
    model: string
  }>): any {
    if (!this.db) return undefined
    const setClauses: string[] = []
    const values: any[] = []

    for (const [key, value] of Object.entries(updates)) {
      if (value !== undefined) {
        setClauses.push(`${key} = ?`)
        values.push(value)
      }
    }

    if (setClauses.length > 0) {
      values.push(id)
      this.db.run(`UPDATE sessions SET ${setClauses.join(', ')} WHERE id = ?`, values)
      this.save()
    }

    return this.getSession(id)
  }

  isDetachedWorktree(folder: string): boolean {
    if (!this.db) throw new Error('Cannot check detached worktrees while the database is closed.')
    const stmt = this.db.prepare('SELECT 1 FROM detached_worktrees WHERE path_key = ?')
    try {
      stmt.bind([worktreeKey(folder)])
      return stmt.step()
    } finally {
      stmt.free()
    }
  }

  removeSession(id: string, detachedWorktree?: string): void {
    if (!this.db) throw new Error('Cannot remove a session while the database is closed.')
    // A failed persistence must not leave a deletion in the live snapshot:
    // an unrelated later save could otherwise silently persist it.
    const before = this.db.export()
    this.db.run('PRAGMA foreign_keys = ON;')
    try {
      // Save the recovery exclusion and removal of the entry and notes together.
      if (detachedWorktree) {
        this.db.run('INSERT OR IGNORE INTO detached_worktrees (path_key) VALUES (?)', [worktreeKey(detachedWorktree)])
      }
      this.db.run("DELETE FROM quick_notes WHERE parent_type = 'session' AND parent_id = ?", [id])
      this.db.run('DELETE FROM sessions WHERE id = ?', [id])
      this.save()
    } catch (error) {
      if (this.sql) {
        try { this.db.close() } catch { /* an export failure may have closed it */ }
        this.db = new this.sql.Database(before)
        this.db.run('PRAGMA foreign_keys = ON;')
      }
      throw error
    }
  }

  // Agent operations
  listAgents(): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM agents ORDER BY created_at DESC')
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  getAgent(id: string): any | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT * FROM agents WHERE id = ?')
    stmt.bind([id])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  addAgent(data: {
    id: string
    name: string
    description?: string
    system_prompt?: string
    mcp_config?: string
    bypass_permissions?: number
    remote_control?: number
    mission?: string
    auto_start?: number
    auto_restart?: number
    restart_delay?: number
    max_restarts?: number
    schedule_minutes?: number
    provider?: string
    model?: string
  }): any {
    if (!this.db) throw new Error('Database not initialized')
    this.db.run(
      `INSERT INTO agents (id, name, description, system_prompt, mcp_config, bypass_permissions, remote_control, mission, auto_start, auto_restart, restart_delay, max_restarts, schedule_minutes, provider, model)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [data.id, data.name, data.description || '', data.system_prompt || '', data.mcp_config || '',
       data.bypass_permissions ?? 1, data.remote_control ?? 0,
       data.mission || '', data.auto_start ?? 0, data.auto_restart ?? 0,
       data.restart_delay ?? 30, data.max_restarts ?? 10, data.schedule_minutes ?? 0,
       data.provider || this.getDefaultProviderFallback(), data.model || '']
    )
    this.save()
    return this.getAgent(data.id)
  }

  updateAgent(id: string, updates: Partial<{
    provider_session_id: string | null
    name: string
    description: string
    system_prompt: string
    mcp_config: string
    status: string
    pid: number | null
    team_name: string | null
    remote_control: number
    mission: string
    auto_start: number
    auto_restart: number
    max_restarts: number
    schedule_minutes: number
    last_run_at: number | null
    provider: string
    model: string
  }>): any {
    if (!this.db) return undefined
    const setClauses: string[] = []
    const values: any[] = []

    for (const [key, value] of Object.entries(updates)) {
      if (value !== undefined) {
        setClauses.push(`${key} = ?`)
        values.push(value)
      }
    }

    if (setClauses.length > 0) {
      values.push(id)
      this.db.run(`UPDATE agents SET ${setClauses.join(', ')} WHERE id = ?`, values)
      this.save()
    }

    return this.getAgent(id)
  }

  removeAgent(id: string): void {
    if (!this.db) return
    this.db.run('DELETE FROM agents WHERE id = ?', [id])
    this.save()
  }

  // Agent run log operations
  saveAgentRun(data: { id: string; agent_id: string; output: string; exit_code: number; started_at: number; completed_at: number; duration_ms: number }): void {
    if (!this.db) return
    this.db.run(
      'INSERT INTO agent_runs (id, agent_id, output, exit_code, started_at, completed_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [data.id, data.agent_id, data.output, data.exit_code, data.started_at, data.completed_at, data.duration_ms]
    )
    this.save()
  }

  listAgentRuns(agentId: string, limit: number = 20): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM agent_runs WHERE agent_id = ? ORDER BY completed_at DESC LIMIT ?')
    stmt.bind([agentId, limit])
    const results: any[] = []
    while (stmt.step()) results.push(stmt.getAsObject())
    stmt.free()
    return results
  }

  getLatestAgentRun(agentId: string): any | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT * FROM agent_runs WHERE agent_id = ? ORDER BY completed_at DESC LIMIT 1')
    stmt.bind([agentId])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  // Agent group operations
  listAgentGroups(): any[] {
    if (!this.db) return []
    const stmt = this.db.prepare('SELECT * FROM agent_groups ORDER BY sort_order ASC')
    const results: any[] = []
    while (stmt.step()) {
      results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
  }

  addAgentGroup(id: string, name: string): any {
    if (!this.db) throw new Error('Database not initialized')
    const stmt = this.db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM agent_groups')
    stmt.step()
    const nextOrder = (stmt.getAsObject() as { next_order: number }).next_order
    stmt.free()
    this.db.run('INSERT INTO agent_groups (id, name, sort_order) VALUES (?, ?, ?)', [id, name, nextOrder])
    this.save()
    return { id, name, sort_order: nextOrder }
  }

  updateAgentGroup(id: string, updates: { name?: string }): any {
    if (!this.db) return undefined
    if (updates.name !== undefined) {
      this.db.run('UPDATE agent_groups SET name = ? WHERE id = ?', [updates.name, id])
      this.save()
    }
    const stmt = this.db.prepare('SELECT * FROM agent_groups WHERE id = ?')
    stmt.bind([id])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  removeAgentGroup(id: string): void {
    if (!this.db) return
    this.db.run('UPDATE agents SET group_id = NULL WHERE group_id = ?', [id])
    this.db.run('DELETE FROM agent_groups WHERE id = ?', [id])
    this.save()
  }

  reorderAgentGroups(groupIds: string[]): void {
    if (!this.db) return
    for (let i = 0; i < groupIds.length; i++) {
      this.db.run('UPDATE agent_groups SET sort_order = ? WHERE id = ?', [i, groupIds[i]])
    }
    this.save()
  }

  // Settings operations
  createMobileDevice(input: CreateMobileDeviceInput): MobileDeviceRecord {
    if (!this.db) throw new Error('Database not initialized')
    this.db.run(
      `INSERT INTO mobile_devices
       (id, name, token_hash, platform, app_version, scopes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        input.name,
        input.tokenHash,
        input.platform || null,
        input.appVersion || null,
        JSON.stringify(input.scopes),
        input.createdAt
      ]
    )
    this.save()

    const created = this.getMobileDeviceByTokenHash(input.tokenHash)
    if (!created) throw new Error('Failed to create mobile device')
    return this.toPublicMobileDevice(created)
  }

  getMobileDeviceByTokenHash(tokenHash: string): MobileDeviceCredentialRecord | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare(
      `SELECT id, name, token_hash, platform, app_version, scopes,
              created_at, last_seen_at, revoked_at
       FROM mobile_devices WHERE token_hash = ?`
    )
    stmt.bind([tokenHash])
    const row = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return row ? this.mapMobileDevice(row, true) as MobileDeviceCredentialRecord : undefined
  }

  listMobileDevices(): MobileDeviceRecord[] {
    if (!this.db) return []
    const stmt = this.db.prepare(
      `SELECT id, name, platform, app_version, scopes,
              created_at, last_seen_at, revoked_at
       FROM mobile_devices ORDER BY created_at DESC`
    )
    const results: MobileDeviceRecord[] = []
    while (stmt.step()) {
      results.push(this.mapMobileDevice(stmt.getAsObject(), false))
    }
    stmt.free()
    return results
  }

  touchMobileDevice(id: string, seenAt: number): void {
    if (!this.db) return
    this.db.run(
      `UPDATE mobile_devices SET last_seen_at = ?
       WHERE id = ? AND revoked_at IS NULL`,
      [seenAt, id]
    )
    this.save()
  }

  revokeMobileDevice(id: string, revokedAt: number = Date.now()): boolean {
    if (!this.db) return false
    const existing = this.db.prepare(
      'SELECT id FROM mobile_devices WHERE id = ? AND revoked_at IS NULL'
    )
    existing.bind([id])
    const canRevoke = existing.step()
    existing.free()
    if (!canRevoke) return false

    this.db.run(
      `UPDATE mobile_devices SET revoked_at = ?
       WHERE id = ? AND revoked_at IS NULL`,
      [revokedAt, id]
    )
    this.save()
    return true
  }

  private mapMobileDevice(
    row: Record<string, unknown>,
    includeCredential: boolean
  ): MobileDeviceRecord | MobileDeviceCredentialRecord {
    let scopes: string[] = []
    try {
      const parsed = JSON.parse(String(row.scopes || '[]'))
      if (Array.isArray(parsed)) scopes = parsed.filter((scope): scope is string => typeof scope === 'string')
    } catch {
      scopes = []
    }

    const device: MobileDeviceRecord = {
      id: String(row.id),
      name: String(row.name),
      platform: row.platform == null ? null : String(row.platform),
      appVersion: row.app_version == null ? null : String(row.app_version),
      scopes,
      createdAt: Number(row.created_at),
      lastSeenAt: row.last_seen_at == null ? null : Number(row.last_seen_at),
      revokedAt: row.revoked_at == null ? null : Number(row.revoked_at)
    }

    if (!includeCredential) return device
    return { ...device, tokenHash: String(row.token_hash) }
  }

  private toPublicMobileDevice(device: MobileDeviceCredentialRecord): MobileDeviceRecord {
    const { tokenHash: _tokenHash, ...publicDevice } = device
    return publicDevice
  }

  private isSecret(key: string): boolean {
    return key.startsWith('apiKey_') || key === 'remoteAuthToken'
  }

  getSetting(key: string): string | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT value FROM settings WHERE key = ?')
    stmt.bind([key])
    const row = stmt.step() ? (stmt.getAsObject() as { value: string }) : undefined
    stmt.free()

    if (!row) return undefined

    if (this.isSecret(key)) {
      try {
        const { safeStorage } = require('electron')
        const buffer = Buffer.from(row.value, 'base64')
        if (safeStorage.isEncryptionAvailable()) {
          return safeStorage.decryptString(buffer)
        }
      } catch (e) {
        // If decryption fails, it's likely plaintext from a previous version.
        // We return it as-is so it can be used, and it will be encrypted on next save.
        return row.value
      }
    }

    return row.value
  }

  setSetting(key: string, value: string): void {
    if (!this.db) return

    let valueToStore = value
    if (this.isSecret(key) && value) {
      try {
        const { safeStorage } = require('electron')
        if (safeStorage.isEncryptionAvailable()) {
          const encrypted = safeStorage.encryptString(value)
          valueToStore = encrypted.toString('base64')
        }
      } catch (e) {
        console.error(`[db] Failed to encrypt secret key ${key}`, e)
      }
    }

    this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, valueToStore])
    this.save()
  }

  // Human-owned inbox; captures have no session relationship.
  listInboxItems(): InboxItem[] {
    if (!this.db) throw new Error('Database not initialized')
    const statement = this.db.prepare('SELECT * FROM inbox_items ORDER BY pinned DESC, COALESCE(sort_order, -created_at) ASC, created_at DESC, id ASC')
    const items: InboxItem[] = []
    try {
      while (statement.step()) {
        const row = statement.getAsObject()
        items.push({ ...row, pinned: row.pinned === 1 } as unknown as InboxItem)
      }
    } finally { statement.free() }
    return items
  }

  createInboxItem(input: InboxCreateInput): InboxItem {
    if (!this.db) throw new Error('Database not initialized')
    const fields = validateInboxInput(input, false)
    if (fields.project_id && !this.getProject(fields.project_id)) throw new Error('This project is no longer available. Choose another project or no project.')
    const item: InboxItem = {
      id: uuidv4(), title: fields.title!, body: fields.body ?? '', project_id: fields.project_id ?? null,
      pinned: false, status: 'open', created_at: Date.now(), updated_at: Date.now(), sort_order: null
    }
    this.db.run('INSERT INTO inbox_items (id, title, body, project_id, pinned, status, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)',
      [item.id, item.title, item.body, item.project_id, item.status, item.created_at, item.updated_at])
    try { this.save() } catch (error) {
      // Keep failed captures retryable without leaving an invisible duplicate in memory.
      this.db.run('DELETE FROM inbox_items WHERE id = ?', [item.id])
      throw error
    }
    return item
  }

  updateInboxItem(id: string, input: InboxUpdateInput): InboxItem {
    if (!this.db) throw new Error('Database not initialized')
    if (typeof id !== 'string') throw new Error('Invalid inbox item.')
    const fields = validateInboxInput(input, true)
    if (fields.project_id && !this.getProject(fields.project_id)) throw new Error('This project is no longer available. Choose another project or no project.')
    const previous = this.listInboxItems().find((item) => item.id === id)
    if (!previous) throw new Error('This inbox item is no longer available. Refresh the inbox.')
    const item = { ...previous, ...fields, updated_at: Date.now() }
    const write = (value: InboxItem) => this.db!.run(
      'UPDATE inbox_items SET title = ?, body = ?, project_id = ?, pinned = ?, status = ?, updated_at = ? WHERE id = ?',
      [value.title, value.body, value.project_id, Number(value.pinned), value.status, value.updated_at, id])
    write(item)
    try { this.save() } catch (error) { write(previous); throw error }
    return item
  }

  reorderInboxItem(id: string, targetId: string): InboxItem[] {
    if (!this.db) throw new Error('Database not initialized')
    const all = this.listInboxItems()
    const source = all.find((item) => item.id === id)
    const target = all.find((item) => item.id === targetId)
    if (!source || !target || source.status !== target.status || source.pinned !== target.pinned) throw new Error('Items must be in the same view and pin group.')
    if (id === targetId) return all
    const group = all.filter((item) => item.status === source.status && item.pinned === source.pinned)
    const from = group.findIndex((item) => item.id === id)
    const to = group.findIndex((item) => item.id === targetId)
    const previous = group.map((item) => ({ id: item.id, sort_order: item.sort_order ?? null }))
    group.splice(to, 0, group.splice(from, 1)[0])
    for (const [index, item] of group.entries()) this.db.run('UPDATE inbox_items SET sort_order = ? WHERE id = ?', [index, item.id])
    try { this.save() } catch (error) {
      for (const item of previous) this.db.run('UPDATE inbox_items SET sort_order = ? WHERE id = ?', [item.sort_order, item.id])
      throw error
    }
    return this.listInboxItems()
  }

  deleteInboxItem(id: string): void {
    if (!this.db) throw new Error('Database not initialized')
    if (typeof id !== 'string' || !id) throw new Error('Invalid inbox item.')
    const item = this.listInboxItems().find((entry) => entry.id === id)
    if (!item) throw new Error('This inbox item is no longer available. Refresh the inbox.')
    this.db.run('DELETE FROM inbox_items WHERE id = ?', [id])
    try { this.save() } catch (error) {
      this.db.run('INSERT INTO inbox_items (id, title, body, project_id, pinned, status, created_at, updated_at, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [item.id, item.title, item.body, item.project_id, Number(item.pinned), item.status, item.created_at, item.updated_at, item.sort_order ?? null])
      throw error
    }
  }

  // Standalone notepad operations (soft deletes preserve tombstones for future sync providers).
  private mapNotepadNote(row: Record<string, unknown>): NotepadNote {
    return {
      id: String(row.id),
      title: String(row.title ?? ''),
      content: String(row.content ?? ''),
      pinned: row.pinned === 1,
      created_at: Number(row.created_at),
      updated_at: Number(row.updated_at),
      deleted_at: row.deleted_at == null ? null : Number(row.deleted_at),
      revision: Number(row.revision ?? 1),
      content_hash: String(row.content_hash ?? ''),
      sync_status: (row.sync_status as NotepadSyncStatus) || 'local',
      remote_id: row.remote_id == null ? null : String(row.remote_id),
      last_synced_at: row.last_synced_at == null ? null : Number(row.last_synced_at)
    }
  }

  private getNotepadNoteRow(id: string): NotepadNote | undefined {
    if (!this.db) throw new Error('Database not initialized')
    const statement = this.db.prepare('SELECT * FROM notepad_notes WHERE id = ?')
    try {
      statement.bind([id])
      return statement.step() ? this.mapNotepadNote(statement.getAsObject()) : undefined
    } finally {
      statement.free()
    }
  }

  listNotepadNotes(): NotepadNote[] {
    if (!this.db) throw new Error('Database not initialized')
    const statement = this.db.prepare(
      'SELECT * FROM notepad_notes WHERE deleted_at IS NULL ORDER BY pinned DESC, updated_at DESC, created_at DESC, id ASC'
    )
    const notes: NotepadNote[] = []
    try {
      while (statement.step()) {
        notes.push(this.mapNotepadNote(statement.getAsObject()))
      }
    } finally {
      statement.free()
    }
    return notes
  }

  listNotepadSyncRecords(): NotepadNote[] {
    if (!this.db) throw new Error('Database not initialized')
    const statement = this.db.prepare(
      'SELECT * FROM notepad_notes ORDER BY updated_at ASC, created_at ASC, id ASC'
    )
    const notes: NotepadNote[] = []
    try {
      while (statement.step()) {
        notes.push(this.mapNotepadNote(statement.getAsObject()))
      }
    } finally {
      statement.free()
    }
    return notes
  }

  createNotepadNote(input: NotepadCreateInput = {}): NotepadNote {
    if (!this.db) throw new Error('Database not initialized')
    const fields = validateNotepadInput(input, false)
    const now = Date.now()
    const title = fields.title ?? ''
    const content = fields.content ?? ''
    const pinned = fields.pinned ?? false
    const note: NotepadNote = {
      id: uuidv4(),
      title,
      content,
      pinned,
      created_at: now,
      updated_at: now,
      deleted_at: null,
      revision: 1,
      content_hash: computeNotepadContentHash(title, content),
      sync_status: 'local',
      remote_id: null,
      last_synced_at: null
    }
    this.db.run(
      `INSERT INTO notepad_notes
       (id, title, content, pinned, created_at, updated_at, deleted_at, revision, content_hash, sync_status, remote_id, last_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL)`,
      [
        note.id,
        note.title,
        note.content,
        Number(note.pinned),
        note.created_at,
        note.updated_at,
        note.revision,
        note.content_hash,
        note.sync_status
      ]
    )
    try { this.save() } catch (error) {
      this.db.run('DELETE FROM notepad_notes WHERE id = ?', [note.id])
      throw error
    }
    return note
  }

  updateNotepadNote(id: string, input: NotepadUpdateInput): NotepadNote {
    if (!this.db) throw new Error('Database not initialized')
    if (typeof id !== 'string' || !id) throw new Error('Invalid notepad note.')
    const fields = validateNotepadInput(input, true)
    const previous = this.getNotepadNoteRow(id)
    if (!previous || previous.deleted_at !== null) {
      throw new Error('This note is no longer available. Refresh the notepad.')
    }
    const title = fields.title ?? previous.title
    const content = fields.content ?? previous.content
    const pinned = fields.pinned ?? previous.pinned
    const note: NotepadNote = {
      ...previous,
      title,
      content,
      pinned,
      updated_at: Date.now(),
      revision: previous.revision + 1,
      content_hash: computeNotepadContentHash(title, content),
      sync_status: previous.sync_status === 'synced' ? 'pending' : previous.sync_status
    }
    const write = (value: NotepadNote) => this.db!.run(
      `UPDATE notepad_notes
       SET title = ?, content = ?, pinned = ?, updated_at = ?, deleted_at = ?, revision = ?, content_hash = ?, sync_status = ?
       WHERE id = ?`,
      [
        value.title,
        value.content,
        Number(value.pinned),
        value.updated_at,
        value.deleted_at,
        value.revision,
        value.content_hash,
        value.sync_status,
        id
      ]
    )
    write(note)
    try { this.save() } catch (error) {
      write(previous)
      throw error
    }
    return note
  }

  deleteNotepadNote(id: string): void {
    if (!this.db) throw new Error('Database not initialized')
    if (typeof id !== 'string' || !id) throw new Error('Invalid notepad note.')
    const previous = this.getNotepadNoteRow(id)
    if (!previous || previous.deleted_at !== null) {
      throw new Error('This note is no longer available. Refresh the notepad.')
    }
    const now = Date.now()
    const next: NotepadNote = {
      ...previous,
      deleted_at: now,
      updated_at: now,
      revision: previous.revision + 1,
      sync_status: previous.sync_status === 'synced' ? 'pending' : previous.sync_status
    }
    const write = (value: NotepadNote) => this.db!.run(
      `UPDATE notepad_notes
       SET title = ?, content = ?, pinned = ?, updated_at = ?, deleted_at = ?, revision = ?, content_hash = ?, sync_status = ?
       WHERE id = ?`,
      [
        value.title,
        value.content,
        Number(value.pinned),
        value.updated_at,
        value.deleted_at,
        value.revision,
        value.content_hash,
        value.sync_status,
        id
      ]
    )
    write(next)
    try { this.save() } catch (error) {
      write(previous)
      throw error
    }
  }

  // Quick Notes operations
  getQuickNote(parentId: string, parentType: string): any | undefined {
    if (!this.db) return undefined
    const stmt = this.db.prepare('SELECT * FROM quick_notes WHERE parent_id = ? AND parent_type = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1')
    stmt.bind([parentId, parentType])
    const result = stmt.step() ? stmt.getAsObject() : undefined
    stmt.free()
    return result
  }

  saveQuickNote(id: string, parentId: string, parentType: string, content: string): void {
    if (!this.db) return
    // Separate windows may both load an empty note and generate their own ID.
    // Reuse the persisted identity so later saves cannot leave competing rows.
    const existing = this.getQuickNote(parentId, parentType)
    this.db.run(
      `INSERT OR REPLACE INTO quick_notes (id, parent_id, parent_type, content, updated_at)
       VALUES (?, ?, ?, ?, strftime('%s','now'))`,
      [existing?.id ?? id, parentId, parentType, content]
    )
    this.save()
  }

  deleteQuickNote(parentId: string, parentType: string): void {
    if (!this.db) return
    this.db.run('DELETE FROM quick_notes WHERE parent_id = ? AND parent_type = ?', [parentId, parentType])
    if (this.db.exec('SELECT changes()')[0].values[0][0]) this.save()
  }

  listQuickNoteParents(): { parent_id: string; parent_type: string }[] {
    if (!this.db) return []
    const stmt = this.db.prepare("SELECT parent_id, parent_type FROM quick_notes WHERE content != ''")
    const results: { parent_id: string; parent_type: string }[] = []
    while (stmt.step()) {
      const row = stmt.getAsObject() as { parent_id: string; parent_type: string }
      results.push(row)
    }
    stmt.free()
    return results
  }

  close(): void {
    if (this.db) {
      this.save()
      this.db.close()
      this.db = null
    }
  }

  flush(): void {
    this.save()
  }
}
