import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeNotepadContentHash,
  NOTEPAD_CONTENT_LIMIT,
  NOTEPAD_TITLE_LIMIT,
  validateNotepadInput
} from '../../../shared/notepad'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('os', () => ({ default: { homedir: () => home.path } }))
import { DatabaseService } from '../database-service'

const tempRoot = path.resolve(process.env.TEMP || process.env.TMP || process.cwd())
let db: DatabaseService

beforeEach(async () => {
  home.path = fs.mkdtempSync(path.join(tempRoot, 'sorcerer-notepad-test-'))
  db = new DatabaseService()
  await db.ensureReady()
})

afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  if (path.resolve(home.path).startsWith(`${tempRoot}${path.sep}`)) {
    fs.rmSync(home.path, { recursive: true, force: true })
  }
})

describe('notepad content hash and validation', () => {
  it('computes stable deterministic hashes and distinguishes boundary splits', () => {
    const hashA = computeNotepadContentHash('Title', 'Body content')
    const hashB = computeNotepadContentHash('Title', 'Body content')
    expect(hashA).toBe(hashB)
    expect(hashA).toMatch(/^[0-9a-f]{16}$/)

    expect(computeNotepadContentHash('ab', 'c')).not.toBe(computeNotepadContentHash('a', 'bc'))
    expect(computeNotepadContentHash('Title', 'Body')).not.toBe(computeNotepadContentHash('Title', 'Body!'))
    expect(computeNotepadContentHash('', '')).toBe(computeNotepadContentHash('', ''))
  })

  it('enforces field whitelist, type checks, and length limits while allowing empty titles', () => {
    expect(validateNotepadInput({}, false)).toEqual({})
    expect(validateNotepadInput({ title: '   ', content: '', pinned: true }, false)).toEqual({
      title: '',
      content: '',
      pinned: true
    })
    expect(validateNotepadInput({ title: 'x'.repeat(NOTEPAD_TITLE_LIMIT) }, true)).toEqual({
      title: 'x'.repeat(NOTEPAD_TITLE_LIMIT)
    })

    for (const invalid of [
      null,
      [],
      'str',
      { title: 'x'.repeat(NOTEPAD_TITLE_LIMIT + 1) },
      { title: 123 },
      { content: 'x'.repeat(NOTEPAD_CONTENT_LIMIT + 1) },
      { content: 42 },
      { pinned: 1 },
      { project_id: 'proj' },
      { session_id: 'sess' },
      { sync_status: 'synced' },
      { revision: 99 }
    ]) {
      expect(() => validateNotepadInput(invalid, true)).toThrow()
    }
  })
})

describe('standalone notepad persistence', () => {
  it('supports create, update, pin ordering, and persistence across DB reload', async () => {
    const first = db.createNotepadNote()
    expect(first).toMatchObject({
      title: '',
      content: '',
      pinned: false,
      deleted_at: null,
      revision: 1,
      sync_status: 'local',
      remote_id: null,
      last_synced_at: null
    })
    expect(first.content_hash).toBe(computeNotepadContentHash('', ''))

    vi.spyOn(Date, 'now').mockReturnValue(first.updated_at + 10)
    const second = db.createNotepadNote({ title: '  Draft  ', content: '# Heading\n\nBody' })
    expect(second.title).toBe('Draft')
    expect(second.content_hash).toBe(computeNotepadContentHash('Draft', '# Heading\n\nBody'))

    expect(db.listNotepadNotes().map((n) => n.id)).toEqual([second.id, first.id])

    vi.spyOn(Date, 'now').mockReturnValue(second.updated_at + 10)
    const updated = db.updateNotepadNote(first.id, {
      title: '  Pinned note ',
      content: 'Important',
      pinned: true
    })
    expect(updated).toMatchObject({
      id: first.id,
      title: 'Pinned note',
      content: 'Important',
      pinned: true,
      revision: 2,
      content_hash: computeNotepadContentHash('Pinned note', 'Important'),
      sync_status: 'local'
    })

    // Create a newer unpinned note; pinned note should remain first
    vi.spyOn(Date, 'now').mockReturnValue(updated.updated_at + 10)
    const third = db.createNotepadNote({ title: 'Newest unpinned' })
    expect(db.listNotepadNotes().map((n) => n.id)).toEqual([first.id, third.id, second.id])

    // Reload from disk and verify everything survived
    vi.restoreAllMocks()
    db.close()
    db = new DatabaseService()
    await db.ensureReady()

    const reloaded = db.listNotepadNotes()
    expect(reloaded.map((n) => n.id)).toEqual([first.id, third.id, second.id])
    expect(reloaded[0]).toMatchObject({
      id: first.id,
      title: 'Pinned note',
      content: 'Important',
      pinned: true,
      revision: 2,
      deleted_at: null,
      content_hash: computeNotepadContentHash('Pinned note', 'Important')
    })
  })

  it('soft-deletes notes as tombstones, increments revision, and rejects edits to deleted notes', async () => {
    const note = db.createNotepadNote({ title: 'Temp', content: 'To be deleted' })
    const updated = db.updateNotepadNote(note.id, { content: 'Updated before delete' })
    expect(updated.revision).toBe(2)

    vi.spyOn(Date, 'now').mockReturnValue(updated.updated_at + 25)
    db.deleteNotepadNote(note.id)

    expect(db.listNotepadNotes()).toEqual([])
    const syncRecords = db.listNotepadSyncRecords()
    expect(syncRecords).toHaveLength(1)
    expect(syncRecords[0]).toMatchObject({
      id: note.id,
      title: 'Temp',
      content: 'Updated before delete',
      revision: 3,
      deleted_at: updated.updated_at + 25,
      updated_at: updated.updated_at + 25,
      sync_status: 'local'
    })

    expect(() => db.updateNotepadNote(note.id, { title: 'Resurrect?' })).toThrow()
    expect(() => db.deleteNotepadNote(note.id)).toThrow()
    expect(() => db.updateNotepadNote('missing-id', { title: 'Nope' })).toThrow()
    expect(() => db.deleteNotepadNote('missing-id')).toThrow()

    vi.restoreAllMocks()
    db.close()
    db = new DatabaseService()
    await db.ensureReady()

    expect(db.listNotepadNotes()).toEqual([])
    expect(db.listNotepadSyncRecords()[0]).toMatchObject({
      id: note.id,
      revision: 3,
      deleted_at: updated.updated_at + 25
    })
  })

  it('marks previously synced notes as pending on update and delete', () => {
    const note = db.createNotepadNote({ title: 'Synced', content: 'v1' })
    // Simulate a future cloud sync provider marking the row as synced
    const rawDb = (db as unknown as { db: { run: (sql: string, params: unknown[]) => void } }).db
    rawDb.run("UPDATE notepad_notes SET sync_status = 'synced', remote_id = 'rem-1', last_synced_at = 1000 WHERE id = ?", [note.id])

    const afterUpdate = db.updateNotepadNote(note.id, { content: 'v2' })
    expect(afterUpdate.sync_status).toBe('pending')
    expect(afterUpdate.revision).toBe(2)
    expect(afterUpdate.remote_id).toBe('rem-1')

    rawDb.run("UPDATE notepad_notes SET sync_status = 'synced' WHERE id = ?", [note.id])
    db.deleteNotepadNote(note.id)
    const tombstone = db.listNotepadSyncRecords().find((entry) => entry.id === note.id)
    expect(tombstone?.sync_status).toBe('pending')
    expect(tombstone?.revision).toBe(3)
    expect(tombstone?.deleted_at).not.toBeNull()
  })

  it('rolls back in-memory state on save failure for create, update, and delete', () => {
    const spy = vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('Disk unavailable')
    })
    expect(() => db.createNotepadNote({ title: 'Lost?' })).toThrow('Disk unavailable')
    expect(db.listNotepadNotes()).toEqual([])
    expect(db.listNotepadSyncRecords()).toEqual([])
    spy.mockRestore()

    const note = db.createNotepadNote({ title: 'Original', content: 'Keep me' })

    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('Disk unavailable')
    })
    expect(() => db.updateNotepadNote(note.id, { title: 'Changed', content: 'Broken' })).toThrow('Disk unavailable')
    expect(db.listNotepadNotes()).toEqual([note])

    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw new Error('Disk unavailable')
    })
    expect(() => db.deleteNotepadNote(note.id)).toThrow('Disk unavailable')
    expect(db.listNotepadNotes()).toEqual([note])
    expect(db.listNotepadSyncRecords()[0].deleted_at).toBeNull()
  })
})
