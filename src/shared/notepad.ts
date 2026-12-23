/** Standalone human-owned notes. Deliberately independent of projects, sessions, and providers. */
export type NotepadSyncStatus = 'local' | 'pending' | 'synced' | 'conflict'

export interface NotepadNote {
  id: string
  title: string
  content: string
  pinned: boolean
  created_at: number
  updated_at: number
  deleted_at: number | null
  revision: number
  content_hash: string
  sync_status: NotepadSyncStatus
  remote_id: string | null
  last_synced_at: number | null
}

export interface NotepadCreateInput {
  title?: string
  content?: string
  pinned?: boolean
}

export interface NotepadUpdateInput {
  title?: string
  content?: string
  pinned?: boolean
}

export const NOTEPAD_TITLE_LIMIT = 200
export const NOTEPAD_CONTENT_LIMIT = 200_000

const ALLOWED_FIELDS = new Set(['title', 'content', 'pinned'])

export function validateNotepadInput(input: unknown, _partial: boolean): NotepadUpdateInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid notepad note.')
  }
  const fields = input as Record<string, unknown>
  if (Object.keys(fields).some((key) => !ALLOWED_FIELDS.has(key))) {
    throw new Error('Unsupported notepad field.')
  }

  const result: NotepadUpdateInput = {}
  if ('title' in fields) {
    if (typeof fields.title !== 'string' || fields.title.trim().length > NOTEPAD_TITLE_LIMIT) {
      throw new Error(`Keep titles under ${NOTEPAD_TITLE_LIMIT} characters.`)
    }
    result.title = fields.title.trim()
  }
  if ('content' in fields) {
    if (typeof fields.content !== 'string' || fields.content.length > NOTEPAD_CONTENT_LIMIT) {
      throw new Error('Note content is too long or invalid.')
    }
    result.content = fields.content
  }
  if ('pinned' in fields) {
    if (typeof fields.pinned !== 'boolean') {
      throw new Error('Invalid pin state.')
    }
    result.pinned = fields.pinned
  }
  return result
}

/**
 * Deterministic pure-JS content fingerprint (dual 32-bit FNV-1a lanes over
 * length-prefixed title + content). Safe in both main and renderer with no
 * Node crypto dependency.
 */
export function computeNotepadContentHash(title: string, content: string): string {
  const input = `${title.length}:${title}\0${content}`
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ input.length
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + (i & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  h1 ^= h1 >>> 16
  h1 = Math.imul(h1, 0x7feb352d)
  h1 ^= h1 >>> 15
  h2 ^= h2 >>> 13
  h2 = Math.imul(h2, 0xc2b2ae35)
  h2 ^= h2 >>> 16
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export interface NotepadSyncCursor {
  token: string | null
  updatedAt: number | null
}

export interface NotepadSyncPullResult {
  notes: NotepadNote[]
  cursor: NotepadSyncCursor
  hasMore: boolean
}

export interface NotepadSyncPushResult {
  accepted: Array<{
    localId: string
    remoteId: string
    revision: number
    syncedAt: number
  }>
  conflicts: Array<{
    localId: string
    remoteNote: NotepadNote
  }>
}

export interface NotepadSyncProviderStatus {
  connected: boolean
  lastSyncedAt: number | null
  error: string | null
}

export interface NotepadSyncProvider {
  id: string
  label: string
  getStatus(): Promise<NotepadSyncProviderStatus>
  push(notes: NotepadNote[]): Promise<NotepadSyncPushResult>
  pull(cursor: NotepadSyncCursor): Promise<NotepadSyncPullResult>
}
