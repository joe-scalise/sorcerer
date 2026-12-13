import { DatabaseSync } from 'node:sqlite'
import { readdir, stat } from 'node:fs/promises'
import os from 'os'
import path from 'node:path'

const rootFilter = "archived = 0 AND source IN ('cli', 'vscode')"
let lastFailure: string | null = null

/** Open the live store read-only so SQLite can use its indexes and committed WAL pages. */
export async function openReadableCodexStateDb(directory = path.join(os.homedir(), '.codex')): Promise<DatabaseSync | null> {
  let names: string[]
  try {
    names = (await readdir(directory)).filter(name => /^state.*\.sqlite$/i.test(name))
  } catch { return null }
  const files = await Promise.all(names.map(async name => {
    const file = path.join(directory, name)
    try { return { file, mtime: (await stat(file)).mtimeMs } } catch { return null }
  }))
  const failures: string[] = []
  for (const { file } of files.filter(file => file !== null).sort((a, b) => b.mtime - a.mtime)) {
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(file, { readOnly: true })
      db.prepare(`SELECT id, cwd FROM threads WHERE ${rootFilter} LIMIT 0`).all()
      lastFailure = null
      return db
    } catch (error) {
      db?.close()
      failures.push(`${file} (${error instanceof Error ? error.message : String(error)})`)
    }
  }
  const signature = failures.join(' | ')
  if (signature && signature !== lastFailure) console.warn(`[codex-state] No readable Codex state DB found: ${signature}`)
  lastFailure = signature
  return null
}

export function getCodexRootThreadCwd(db: DatabaseSync, threadId: string): string | undefined {
  return db.prepare(`SELECT cwd FROM threads WHERE id = ? AND ${rootFilter}`).get(threadId)?.cwd as string | undefined
}

export interface CodexThreadIdentity {
  id: string
  cwd: string
  created_at: number
  updated_at: number
}

export function readCodexRootIdentities(db: DatabaseSync): Iterable<CodexThreadIdentity> {
  return db.prepare(`SELECT id, cwd, created_at, updated_at FROM threads WHERE ${rootFilter} ORDER BY updated_at DESC`).iterate() as unknown as Iterable<CodexThreadIdentity>
}

/** Read resumable user threads, including conversations started in the editor. */
export function prepareCodexRootThreads(db: DatabaseSync) {
  const columns = db.prepare('PRAGMA table_info(threads)').all().map(row => row.name)
  const title = columns.includes('name')
    ? "COALESCE(NULLIF(TRIM(name), ''), title)"
    : 'title'
  const model = columns.includes('model') ? 'model' : "'' AS model"
  return db.prepare(`
    SELECT id, cwd, ${title} AS title, created_at, updated_at, ${model}
    FROM threads
    WHERE ${rootFilter}
    ORDER BY updated_at DESC
  `)
}
