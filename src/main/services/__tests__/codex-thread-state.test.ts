import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { getCodexRootThreadCwd, openReadableCodexStateDb, prepareCodexRootThreads } from '../codex-thread-state'

it('includes CLI and editor conversations, prefers custom names, and excludes archived and subagent threads', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, name TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, archived INTEGER, model TEXT)')
    const add = (id: string, source: string, archived = 0, name: string | null = null) => {
      db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 1, 2, ?, ?, ?)').run(id, 'C:\\work', 'Original prompt', name, source, archived, 'model')
    }
    add('cli', 'cli')
    add('editor', 'vscode', 0, 'Summarize Deployment Day work')
    add('child', '{"subagent":{"thread_spawn":{}}}')
    add('archived', 'vscode', 1)
    const rows = prepareCodexRootThreads(db).all()
    expect(rows.map(row => row.id).sort()).toEqual(['cli', 'editor'])
    expect(rows.find(row => row.id === 'editor')?.title).toBe('Summarize Deployment Day work')
    expect(rows.find(row => row.id === 'cli')?.title).toBe('Original prompt')
  } finally { db.close() }
})

it('supports older schemas and retains older threads beyond the former global limits', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, archived INTEGER)')
    for (let i = 0; i < 505; i++) {
      db.prepare("INSERT INTO threads VALUES (?, ?, ?, 1, ?, 'cli', 0)").run(String(i), 'C:\\work', 'Old title', i)
    }
    const rows = prepareCodexRootThreads(db).all()
    expect(rows).toHaveLength(505)
    expect(rows.at(-1)).toMatchObject({ id: '0', title: 'Old title', model: '' })
  } finally { db.close() }
})

it('validates a newly committed WAL thread by ID while its writer stays open', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sorcerer-codex-state-'))
  const writer = new DatabaseSync(path.join(dir, 'state_5.sqlite'))
  try {
    writer.exec(`PRAGMA journal_mode=WAL;
      PRAGMA wal_autocheckpoint=0;
      CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT, source TEXT, archived INTEGER);
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO threads VALUES ('fresh', 'project', 'vscode', 0), ('old', 'project', 'cli', 1);`)
    const reader = await openReadableCodexStateDb(dir)
    expect(reader).toBeTruthy()
    try {
      expect(getCodexRootThreadCwd(reader!, 'fresh')).toBe('project')
      expect(getCodexRootThreadCwd(reader!, 'old')).toBeUndefined()
      expect(() => reader!.exec('DELETE FROM threads')).toThrow()
    } finally { reader?.close() }
  } finally {
    writer.close()
    await rm(dir, { recursive: true, force: true })
  }
})
