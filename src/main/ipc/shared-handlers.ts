import { sameWorkspaceTarget, type Session, type WorkspaceCommand } from '../../shared/session'
import { MAX_RESUME_HEALTH_BATCH, type SessionResumeHealth } from '../../shared/resume-health'
import { getFeatureFlags, requireStandaloneAgents } from '../services/features'
import { v4 as uuidv4 } from 'uuid'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { simpleGit } from 'simple-git'
import { extractCodexThreadIdFromOutput } from '../services/codex-live-identity'
import { getCodexRootThreadCwd, openReadableCodexStateDb, prepareCodexRootThreads, readCodexRootIdentities, type CodexThreadIdentity } from '../services/codex-thread-state'
import { persistTerminalLaunch } from '../services/terminal-launch'
import { PTYService } from '../services/pty-service'
import { DatabaseService } from '../services/database-service'
import { WorktreeService } from '../services/worktree-service'
import { FileWatcherService } from '../services/file-watcher-service'
import { getProviderRunner, getProviderRunners } from '../services/provider-runners'
import { getDefaultProviderId, listProviders as listProviderRegistry, refreshProviders as refreshProviderRegistry, resolveLaunchModel } from '../services/provider-registry'
import { isSafeAutomaticallyAdvertisedIpv4 } from '../server/remote-network'

// ── Services interface ──────────────────────────────────────

export interface HandlerServices {
  db: DatabaseService
  pty: PTYService
  worktree: WorktreeService
  fileWatcher: FileWatcherService
}

function workspaceContainsRuntime(worktreePath: string): boolean {
  const workspace = path.resolve(worktreePath)
  return [process.cwd(), process.execPath, __dirname].some((candidate) => {
    const relative = path.relative(workspace, path.resolve(candidate))
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  })
}

// ── Helpers ─────────────────────────────────────────────────

/**
 * Check if Claude Code has conversation data for a given working directory.
 * Claude stores conversations in ~/.claude/projects/<encoded-path>/ where
 * the encoded path replaces all non-alphanumeric characters with dashes.
 * Returns true if at least one .jsonl conversation file exists.
 */
export function hasClaudeConversation(cwd: string): boolean {
  return hasClaudeRuntimeSession(cwd) || hasClaudeTranscript(cwd)
}

/**
 * Get the Claude projects directory for a given working directory.
 */
function getConvDir(cwd: string): string {
  const encoded = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  return path.join(os.homedir(), '.claude', 'projects', encoded)
}

function getClaudeSessionsDir(): string {
  return path.join(os.homedir(), '.claude', 'sessions')
}

function readClaudeRuntimeSessions(cwd?: string): Array<{ sessionId: string; cwd: string; startedAt: number }> {
  const sessionsDir = getClaudeSessionsDir()
  if (!fs.existsSync(sessionsDir)) return []

  const normalizedCwd = cwd ? normalizeComparablePath(cwd) : null

  try {
    return fs.readdirSync(sessionsDir)
      .filter((entry) => entry.endsWith('.json'))
      .map((entry) => {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(sessionsDir, entry), 'utf8')) as {
            sessionId?: string
            cwd?: string
            startedAt?: number
          }
          if (!raw.sessionId || !raw.cwd) return null
          if (normalizedCwd && normalizeComparablePath(raw.cwd) !== normalizedCwd) return null
          return {
            sessionId: String(raw.sessionId),
            cwd: String(raw.cwd),
            startedAt: Number(raw.startedAt || 0)
          }
        } catch {
          return null
        }
      })
      .filter((entry): entry is { sessionId: string; cwd: string; startedAt: number } => entry !== null)
      .sort((left, right) => right.startedAt - left.startedAt)
  } catch {
    return []
  }
}

function hasClaudeRuntimeSession(cwd: string): boolean {
  return readClaudeRuntimeSessions(cwd).length > 0
}

function extractClaudeTranscriptTitle(lines: string[]): string {
  let lastPrompt = ''
  let lastUserMessage = ''

  for (const line of lines) {
    try {
      const record = JSON.parse(line) as {
        type?: string
        lastPrompt?: string
        message?: { role?: string; content?: string | Array<{ type?: string; text?: string }> }
      }

      if (record.type === 'last-prompt' && typeof record.lastPrompt === 'string') {
        lastPrompt = record.lastPrompt.trim()
      }

      if (record.message?.role === 'user') {
        const content = record.message.content
        if (typeof content === 'string') {
          lastUserMessage = content.trim()
        } else if (Array.isArray(content)) {
          const text = content
            .map((part) => typeof part?.text === 'string' ? part.text : '')
            .join(' ')
            .trim()
          if (text) lastUserMessage = text
        }
      }
    } catch {
      // Ignore malformed transcript lines.
    }
  }

  const title = lastPrompt || lastUserMessage
  return title.replace(/\s+/g, ' ').trim()
}

function readClaudeTranscriptSessions(cwd: string): Array<{ sessionId: string; cwd: string; updatedAt: number; title: string }> {
  const convDir = getConvDir(cwd)
  if (!fs.existsSync(convDir)) return []

  try {
    return fs.readdirSync(convDir)
      .filter((entry) => entry.endsWith('.jsonl'))
      .map((entry) => {
        try {
          const fullPath = path.join(convDir, entry)
          const sessionId = entry.replace(/\.jsonl$/i, '')
          const stat = fs.statSync(fullPath)
          const lines = fs.readFileSync(fullPath, 'utf8').split(/\r?\n/).filter(Boolean)
          let assistantMessages = 0
          for (const line of lines) {
            try {
              const record = JSON.parse(line) as { type?: string; message?: { role?: string } }
              if (record.type === 'assistant' || record.message?.role === 'assistant') {
                assistantMessages += 1
                break
              }
            } catch {
              // Ignore malformed transcript lines.
            }
          }
          if (assistantMessages === 0) return null
          const title = extractClaudeTranscriptTitle(lines)
          return {
            sessionId,
            cwd,
            updatedAt: Math.floor(stat.mtimeMs),
            title
          }
        } catch {
          return null
        }
      })
      .filter((entry): entry is { sessionId: string; cwd: string; updatedAt: number; title: string } => entry !== null)
      .sort((left, right) => right.updatedAt - left.updatedAt)
  } catch {
    return []
  }
}

function hasClaudeTranscript(cwd: string): boolean {
  const convDir = getConvDir(cwd)
  if (!fs.existsSync(convDir)) return false
  try {
    const entries = fs.readdirSync(convDir)
    return entries.some((entry) => entry.endsWith('.jsonl'))
  } catch {
    return false
  }
}

function runtimeSessionExists(cwd: string, claudeSessionId: string): boolean {
  return readClaudeRuntimeSessions(cwd).some((entry) => entry.sessionId === claudeSessionId)
}

function findMostRecentClaudeRuntimeSession(cwd: string): string | null {
  return readClaudeRuntimeSessions(cwd)[0]?.sessionId || null
}

type ExternalSessionImportCandidate = {
  id: string
  provider: string
  providerSessionId: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number | null
  branch: string
  model: string
  projectId: string | null
  projectName: string
  projectPath: string
  willCreateProject: boolean
}

export type ProviderSubAgent = {
  threadId: string
  parentThreadId: string
  nickname: string | null
  role: string | null
  title: string
  status: string
  updatedAt: number | null
  createdAt: number | null
  depth: number
}

type CodexSessionIdentitySource =
  | 'stored'
  | 'live-output'
  | 'scrollback'
  | 'exit-output'
  | 'cwd-recovery'
  | 'resume-discovery'

function normalizeTimestampForSort(timestamp: number | null | undefined): number {
  if (!timestamp) return 0
  return timestamp > 10_000_000_000 ? timestamp : timestamp * 1000
}

function normalizeProviderTimestamp(timestamp: number | null | undefined): number | null {
  if (!timestamp) return null
  return timestamp > 10_000_000_000 ? timestamp : timestamp * 1000
}

function slugifySessionLabel(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return normalized.slice(0, 28).replace(/-+$/g, '') || 'imported-session'
}

async function detectBranchForPath(cwd: string): Promise<string> {
  try {
    const git = simpleGit(cwd)
    const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim()
    return branch === 'HEAD' ? '' : branch
  } catch {
    return ''
  }
}

function deriveImportedSessionName(candidate: {
  provider: string
  title: string
  branch: string
  cwd: string
}): string {
  const branchLeaf = candidate.branch.split('/').pop()?.trim() || ''
  if (branchLeaf && !['main', 'master'].includes(branchLeaf.toLowerCase())) {
    return slugifySessionLabel(branchLeaf)
  }

  const title = candidate.title.trim()
  if (title) {
    return slugifySessionLabel(title.split(/\s+/).slice(0, 4).join(' '))
  }

  return slugifySessionLabel(path.basename(candidate.cwd))
}

/**
 * Check whether a specific claude_session_id has a conversation file on disk.
 */
function conversationFileExists(cwd: string, claudeSessionId: string): boolean {
  const convDir = getConvDir(cwd)
  const filePath = path.join(convDir, `${claudeSessionId}.jsonl`)
  return fs.existsSync(filePath)
}

function claudeSessionExists(cwd: string, claudeSessionId: string): boolean {
  return conversationFileExists(cwd, claudeSessionId) || runtimeSessionExists(cwd, claudeSessionId)
}

/**
 * Find the most recent conversation file in a project directory.
 * Returns the session ID (filename without .jsonl) or null if none found.
 */
function findMostRecentConversation(cwd: string): string | null {
  const convDir = getConvDir(cwd)
  if (!fs.existsSync(convDir)) return null
  try {
    const entries = fs.readdirSync(convDir)
      .filter((e) => e.endsWith('.jsonl'))
      .map((e) => ({
        id: e.replace('.jsonl', ''),
        mtime: fs.statSync(path.join(convDir, e)).mtimeMs
      }))
      .sort((a, b) => b.mtime - a.mtime)
    return entries.length > 0 ? entries[0].id : null
  } catch {
    return null
  }
}

/**
 * Pre-trust a directory for an AI provider so it skips the interactive trust prompt.
 */
export function ensureProviderTrust(provider: string, cwd: string): void {
  const normalizedProvider = provider.toLowerCase()
  try {
    if (normalizedProvider === 'claude') {
      ensureClaudeTrust(cwd)
      return
    }
  } catch {
    // Best effort — don't block agent launch if we can't write
  }
}

function normalizeComparablePath(targetPath: string): string {
  return targetPath.replace(/^\\\\\?\\/, '').replace(/\//g, '\\').toLowerCase()
}

export function resolveSessionWorkingDirectory(
  db: Pick<DatabaseService, 'getProject'>,
  session: any,
  options: { allowProjectFallback?: boolean; pathExists?: (targetPath: string) => boolean } = {}
): string | null {
  const pathExists = options.pathExists || ((targetPath: string) => fs.existsSync(targetPath))
  const worktreePath = session?.worktree_path as string | undefined
  if (worktreePath && pathExists(worktreePath)) {
    return worktreePath
  }

  if (!options.allowProjectFallback || !worktreePath) {
    return null
  }

  const projectPath = db.getProject(session.project_id as string)?.path as string | undefined
  if (!projectPath || !pathExists(projectPath)) {
    return null
  }

  return normalizeComparablePath(projectPath) === normalizeComparablePath(worktreePath)
    ? projectPath
    : null
}

export function getCodexRecoveryAnchor(session: any): number | null {
  const providerSessionCapturedAt = session?.provider_session_captured_at as number | null | undefined
  const startedAt = session?.started_at as number | null | undefined
  const createdAt = session?.created_at as number | null | undefined
  const hasPinnedProviderThread = !!(session?.provider_session_id as string | null | undefined)
  const isLaunching = (session?.resume_status as string | null | undefined) === 'launching'

  if (providerSessionCapturedAt) return providerSessionCapturedAt
  if (!hasPinnedProviderThread && isLaunching && startedAt) return startedAt
  return (
    createdAt ||
    startedAt ||
    null
  )
}

export function selectCodexThreadForAnchor(
  matches: Array<{ id: string; created_at: number; updated_at: number }>,
  anchorAt?: number | null
): string | null {
  if (matches.length === 0) return null
  if (!anchorAt) return matches[0]?.id || null

  const proximityWindowSeconds = 300
  const anchoredMatches = matches.filter((match) =>
    Math.abs(match.created_at - anchorAt) <= proximityWindowSeconds
  )
  if (anchoredMatches.length === 0) return null

  anchoredMatches.sort((left, right) => {
    const leftDistance = Math.abs(left.created_at - anchorAt)
    const rightDistance = Math.abs(right.created_at - anchorAt)
    if (leftDistance !== rightDistance) return leftDistance - rightDistance
    return right.updated_at - left.updated_at
  })

  return anchoredMatches[0]?.id || null
}

export function selectStrictCodexThreadForAnchor(
  matches: Array<{ id: string; created_at: number; updated_at: number }>,
  anchorAt?: number | null
): string | null {
  if (matches.length === 0 || !anchorAt) return null

  const strictWindowSeconds = 15
  const anchoredMatches = matches
    .map((match) => ({
      ...match,
      distance: Math.abs(match.created_at - anchorAt)
    }))
    .filter((match) => match.distance <= strictWindowSeconds)
    .sort((left, right) => {
      if (left.distance !== right.distance) return left.distance - right.distance
      return right.updated_at - left.updated_at
    })

  if (anchoredMatches.length === 0) return null
  if (anchoredMatches.length > 1 && anchoredMatches[0].distance === anchoredMatches[1].distance) {
    return null
  }

  return anchoredMatches[0]?.id || null
}

function isHeuristicCodexThreadSource(source: string | null | undefined): boolean {
  return source === 'cwd-recovery' || source === 'resume-discovery'
}

function directoryKey(session: any): string {
  return JSON.stringify([String(session.provider || 'claude'), normalizeComparablePath(session.worktree_path)])
}

function indexSessionDirectories(db: DatabaseService) {
  const occupants = new Map<string, Set<string>>()
  for (const candidate of db.listSessions()) {
    if (!candidate?.worktree_path || candidate.type === 'quick-terminal' ||
        candidate.status === 'deleted' || candidate.status === 'archived') continue
    const key = directoryKey(candidate)
    const ids = occupants.get(key) ?? new Set<string>()
    ids.add(candidate.id)
    occupants.set(key, ids)
  }
  return occupants
}

function canRecoverInDirectory(occupants: Map<string, Set<string>>, session: any): boolean {
  if (!session?.worktree_path) return false
  const ids = occupants.get(directoryKey(session))
  return !ids || (ids.size === 1 && ids.has(session.id))
}

export function canRecoverSessionByCwd(db: DatabaseService, session: any): boolean {
  if (!session?.worktree_path) return false
  return canRecoverInDirectory(indexSessionDirectories(db), session)
}

// Sidebar checks share a snapshot only within this request. Resume itself
// always rechecks the current session and its siblings before launching.
export async function getSessionResumeHealthBatch(
  services: Pick<HandlerServices, 'db' | 'pty'>,
  ids: unknown
): Promise<Array<SessionResumeHealth | null>> {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_RESUME_HEALTH_BATCH ||
      Array.from(ids).some(id => typeof id !== 'string' || !id.trim() || id.length > 256) ||
      new Set(ids).size !== ids.length) {
    throw new Error('Invalid resume health batch')
  }

  let occupants: ReturnType<typeof indexSessionDirectories> | undefined
  const canRecover = (session: any) =>
    canRecoverInDirectory(occupants ??= indexSessionDirectories(services.db), session)
  const results: Array<SessionResumeHealth | null> = []
  // Bound concurrent provider reads and let Electron handle input between
  // groups, including when the individual checks complete synchronously.
  for (let i = 0; i < ids.length; i += 4) {
    if (i) await new Promise<void>(resolve => setImmediate(resolve))
    results.push(...await Promise.all(ids.slice(i, i + 4).map(id =>
      getSessionResumeHealth(services, id, canRecover).catch(() => null)
    )))
  }
  return results
}

export async function getSessionResumeHealth(
  { db, pty }: Pick<HandlerServices, 'db' | 'pty'>,
  sessionId: string,
  canRecover = (session: any) => canRecoverSessionByCwd(db, session)
): Promise<SessionResumeHealth> {
  const session = db.getSession(sessionId)
  if (!session) {
    return {
      canResume: false,
      level: 'warning',
      reason: 'Session not found.',
      guidance: ['Reload the session list and verify the session still exists.']
    }
  }

  const cwd = resolveSessionWorkingDirectory(db, session, { allowProjectFallback: true })
  if (!cwd) {
    return {
      canResume: false,
      level: 'warning',
      reason: 'The session working directory is no longer available.',
      guidance: ['Restore the project path or create a new session from the project root.']
    }
  }

  const provider = (session.provider as string) || 'claude'

  if (session.type === 'quick-terminal') {
    return { canResume: true, level: 'ok', reason: null, guidance: [] }
  }

  const sessionBackend = getProviderRunner(provider).sessionBackend
  if (sessionBackend) {
    const valid = sessionBackend.validate(session.provider_session_id, cwd)
    return {
      canResume: valid, level: valid ? 'ok' : 'warning',
      reason: valid ? null : `${sessionBackend.label} is missing or does not match this working directory.`,
      guidance: valid ? [] : ['Import the intended conversation or start a new session. Sign in to the provider CLI if the first launch did not complete.']
    }
  }

  if (provider === 'claude') {
    const claudeSessionId = session.claude_session_id as string | undefined
    if (claudeSessionId && claudeSessionExists(cwd, claudeSessionId)) {
      return { canResume: true, level: 'ok', reason: null, guidance: [] }
    }
    if (!canRecover(session)) {
      return {
        canResume: false,
        level: 'warning',
        reason: 'This direct session shares a project directory with other sessions, and its pinned Claude conversation is missing.',
        guidance: [
          'Resume the still-intact sibling session if that is the conversation you need.',
          'Create a worktree-backed session when you need parallel independent histories.',
          'Archive or delete stale duplicate direct sessions after confirming which one is canonical.'
        ]
      }
    }
    return { canResume: true, level: 'ok', reason: null, guidance: [] }
  }

  if (provider === 'codex') {
    const resolvedThread = await resolveCodexThreadForSession({ db, pty }, sessionId)
    if (resolvedThread.id) {
      const current = db.getSession(sessionId)
      if (current && !current.provider_session_id && !session.provider_session_id &&
          current.resume_status === 'launching' && session.resume_status === 'launching' &&
          current.pid === session.pid && current.started_at === session.started_at && resolvedThread.source) {
        persistCodexSessionIdentity(db, sessionId, resolvedThread.id, resolvedThread.source)
      }
      return { canResume: true, level: 'ok', reason: null, guidance: [] }
    }
    if ((session.resume_status as string | undefined) === 'launching') {
      return {
        canResume: false,
        level: 'warning',
        reason: (session.resume_reason as string | undefined) || 'Codex thread identity is still being captured for this session.',
        guidance: [
          'Keep the session running until Sorcerer captures the Codex thread.',
          'If the session already ended, start a new session instead of attempting an ambiguous resume.'
        ]
      }
    }
    if ((session.resume_status as string | undefined) === 'degraded') {
      return {
        canResume: false,
        level: 'warning',
        reason: (session.resume_reason as string | undefined) || 'Codex thread identity is missing for this session.',
        guidance: [
          'Start a fresh session if you no longer need to preserve the old Codex thread.',
          'Use worktree-backed sessions for parallel independent Codex work.',
          'Keep the session running until Sorcerer captures its thread identity.'
        ]
      }
    }
    return {
      canResume: false,
      level: 'warning',
      reason: 'Codex thread identity is missing for this session.',
      guidance: [
        'Keep the session running until Sorcerer captures the Codex thread.',
        'If the thread already exists in Codex CLI state, try Resume Session again after restarting Sorcerer.',
        'Start a new session if you no longer need the original Codex thread.'
      ]
    }
  }

  if (provider === 'gemini') {
    return {
      canResume: false,
      level: 'warning',
      restartOnly: true,
      reason: 'Gemini CLI sessions are restart-only in Sorcerer right now; there is no provider-backed resume identity.',
      guidance: [
        'Use New Session to continue working in the same project.',
        'Keep long-running work in a single live session if you need continuity until Sorcerer adds Gemini resume support.'
      ]
    }
  }

  if (provider === 'opencode') {
    return {
      canResume: false,
      level: 'warning',
      restartOnly: true,
      reason: 'OpenCode sessions are restart-only in Sorcerer right now; there is no provider-backed resume identity.',
      guidance: [
        'Use New Session to continue working in the same project.',
        'Keep long-running work in a single live session if you need continuity until Sorcerer adds OpenCode resume support.'
      ]
    }
  }

  return { canResume: true, level: 'ok', reason: null, guidance: [] }
}

export function getSessionDiagnostics(
  { db }: Pick<HandlerServices, 'db'>,
  sessionId: string
): {
  sessionId: string
  provider: string
  providerThreadId: string | null
  providerThreadLabel: string
  providerThreadSource: string | null
  resumeStatus: string | null
  resumeReason: string | null
  worktreePath: string | null
  lastOutputTail: string | null
  lastExitCode: number | null
  lastExitedAt: number | null
} | null {
  const session = db.getSession(sessionId)
  if (!session) return null

  const provider = (session.provider as string) || 'claude'
  const providerThreadId =
    provider === 'claude'
      ? (session.claude_session_id as string | null | undefined) || null
      : (session.provider_session_id as string | null | undefined) || null
  const providerThreadLabel = getProviderRunner(provider).sessionBackend?.label || (
    provider === 'codex'
      ? 'Codex Thread'
      : provider === 'claude'
        ? 'Claude Session'
        : 'Provider Session')

  return {
    sessionId: session.id as string,
    provider,
    providerThreadId,
    providerThreadLabel,
    providerThreadSource: (session.provider_session_source as string | null | undefined) || null,
    resumeStatus: (session.resume_status as string | null | undefined) || null,
    resumeReason: (session.resume_reason as string | null | undefined) || null,
    worktreePath: (session.worktree_path as string | null | undefined) || null,
    lastOutputTail: (session.last_output_tail as string | null | undefined) || null,
    lastExitCode: (session.last_exit_code as number | null | undefined) ?? null,
    lastExitedAt: (session.last_exited_at as number | null | undefined) ?? null
  }
}

export function markSessionResumeState(
  db: DatabaseService,
  sessionId: string,
  status: 'launching' | 'ready' | 'degraded' | 'unsupported',
  reason: string | null
): void {
  db.updateSession(sessionId, {
    resume_status: status,
    resume_reason: reason
  })
}

function getCodexThreadAnchorForPersistence(
  session: any,
  providerSessionId: string,
  now: number
): number {
  if (
    session.provider_session_id === providerSessionId &&
    typeof session.provider_session_captured_at === 'number' &&
    session.provider_session_captured_at > 0
  ) {
    return session.provider_session_captured_at as number
  }

  const startedAt = session.started_at as number | null | undefined
  const capturedAt = session.provider_session_captured_at as number | null | undefined
  const createdAt = session.created_at as number | null | undefined

  return startedAt || capturedAt || createdAt || now
}

function getInitialResumeState(provider: string): { status: 'launching' | 'ready' | 'unsupported'; reason: string | null } {
  if (provider === 'codex') {
    return { status: 'launching', reason: 'Waiting for Codex thread capture.' }
  }
  if (provider === 'gemini') {
    return { status: 'unsupported', reason: 'Gemini CLI does not provide a session resume contract in Sorcerer yet.' }
  }
  if (provider === 'opencode') {
    return { status: 'unsupported', reason: 'OpenCode does not provide a session resume contract in Sorcerer yet.' }
  }
  return { status: 'ready', reason: null }
}

export function persistCodexSessionIdentity(
  db: DatabaseService,
  sessionId: string,
  providerSessionId: string,
  source: CodexSessionIdentitySource
): void {
  const session = db.getSession(sessionId)
  if (!session) return

  const now = Math.floor(Date.now() / 1000)
  const threadAnchor = getCodexThreadAnchorForPersistence(session, providerSessionId, now)
  const updates: Record<string, unknown> = {
    provider_session_validated_at: now,
    resume_status: 'ready',
    resume_reason: null
  }

  if (session.provider_session_id !== providerSessionId) {
    updates.provider_session_id = providerSessionId
    updates.provider_session_captured_at = threadAnchor
    updates.provider_session_source = source
  } else if (session.provider_session_source !== source) {
    updates.provider_session_source = source
  }

  db.updateSession(sessionId, updates)
}

export async function getImportedCodexSessionState(
  providerSessionId: string | undefined,
  cwd: string,
  options: {
    belongsToCwd?: (threadId: string, targetCwd: string) => Promise<boolean>
    validatedAt?: number
  } = {}
): Promise<{
  providerSessionId: string | undefined
  providerSessionValidatedAt: number | null
  providerSessionSource: string
  resumeStatus: 'ready' | 'degraded'
  resumeReason: string | null
}> {
  const belongsToCwd = options.belongsToCwd || codexThreadBelongsToCwd
  const validatedAt = options.validatedAt ?? Math.floor(Date.now() / 1000)
  const canValidate = !!providerSessionId && await belongsToCwd(providerSessionId, cwd)

  if (canValidate) {
    return {
      providerSessionId,
      providerSessionValidatedAt: validatedAt,
      providerSessionSource: 'import',
      resumeStatus: 'ready',
      resumeReason: null
    }
  }

  return {
    providerSessionId,
    providerSessionValidatedAt: null,
    providerSessionSource: 'import-unverified',
    resumeStatus: 'degraded',
    resumeReason: 'Imported Codex thread could not be validated for this working directory.'
  }
}

export async function resolveCodexExitThreadIdentity(
  session: any,
  scrollbackText: string,
  options: {
    cwd: string | null
    allowCwdRecovery: boolean
    threadBelongsToCwd?: (threadId: string, cwd: string) => Promise<boolean>
    findThreadIdForCwd?: (cwd: string, anchorAt?: number | null) => Promise<string | null>
  }
): Promise<{ providerSessionId: string | null; source: 'exit-output' | 'cwd-recovery' | 'resume-discovery' | null }> {
  const extractedThreadId = extractCodexThreadIdFromOutput(scrollbackText)
  const threadBelongsToCwd = options.threadBelongsToCwd || codexThreadBelongsToCwd
  const findThreadIdForCwd = options.findThreadIdForCwd || findStrictCodexThreadIdForCwd

  const validatedExtractedThreadId =
    extractedThreadId && options.cwd && await threadBelongsToCwd(extractedThreadId, options.cwd)
      ? extractedThreadId
      : null

  const recoveredThreadId =
    !validatedExtractedThreadId && options.cwd
      ? await findThreadIdForCwd(options.cwd, getCodexRecoveryAnchor(session))
      : null

  const providerSessionId = validatedExtractedThreadId || recoveredThreadId
  if (!providerSessionId) {
    return { providerSessionId: null, source: null }
  }

  if (validatedExtractedThreadId) {
    return { providerSessionId, source: 'exit-output' }
  }

  return {
    providerSessionId,
    source: session.provider_session_id ? 'resume-discovery' : 'cwd-recovery'
  }
}

function parseCodexSubAgentSource(source: string | null | undefined): {
  parentThreadId: string | null
  depth: number
  nickname: string | null
  role: string | null
} {
  if (!source || source === 'cli') {
    return { parentThreadId: null, depth: 0, nickname: null, role: null }
  }

  try {
    const parsed = JSON.parse(source) as {
      subagent?: {
        thread_spawn?: {
          parent_thread_id?: string
          depth?: number
          agent_nickname?: string | null
          agent_role?: string | null
        }
      }
    }
    const spawn = parsed.subagent?.thread_spawn
    return {
      parentThreadId: typeof spawn?.parent_thread_id === 'string' ? spawn.parent_thread_id : null,
      depth: typeof spawn?.depth === 'number' ? spawn.depth : 0,
      nickname: typeof spawn?.agent_nickname === 'string' ? spawn.agent_nickname : null,
      role: typeof spawn?.agent_role === 'string' ? spawn.agent_role : null
    }
  } catch {
    return { parentThreadId: null, depth: 0, nickname: null, role: null }
  }
}

export function resolveCodexSubAgentRow(row: {
  id?: string
  title?: string
  edge_status?: string | null
  updated_at?: number | null
  created_at?: number | null
  agent_nickname?: string | null
  agent_role?: string | null
  source?: string | null
  parent_thread_id?: string | null
}): ProviderSubAgent | null {
  if (!row.id) return null

  const parsedSource = parseCodexSubAgentSource(row.source)
  const parentThreadId = row.parent_thread_id || parsedSource.parentThreadId
  if (!parentThreadId) return null

  return {
    threadId: String(row.id),
    parentThreadId: String(parentThreadId),
    nickname: row.agent_nickname || parsedSource.nickname || null,
    role: row.agent_role || parsedSource.role || null,
    title: String(row.title || '').trim() || 'Codex sub-agent',
    status: String(row.edge_status || 'active'),
    updatedAt: normalizeProviderTimestamp(row.updated_at),
    createdAt: normalizeProviderTimestamp(row.created_at),
    depth: parsedSource.depth > 0 ? parsedSource.depth : 1
  }
}

export async function listProviderSubAgents(
  { db }: Pick<HandlerServices, 'db'>,
  sessionId: string
): Promise<ProviderSubAgent[]> {
  const session = db.getSession(sessionId)
  if (!session || session.provider !== 'codex') return []

  const providerSessionId = session.provider_session_id as string | null | undefined
  if (!providerSessionId) return []

  const stateDb = await openReadableCodexStateDb()
  if (!stateDb) return []

  try {
    const stmt = stateDb.prepare(`
      SELECT
        child.id,
        child.title,
        child.updated_at,
        child.created_at,
        child.agent_nickname,
        child.agent_role,
        child.source,
        edge.parent_thread_id,
        edge.status AS edge_status
      FROM thread_spawn_edges edge
      JOIN threads child ON child.id = edge.child_thread_id
      WHERE edge.parent_thread_id = ?
        AND child.archived = 0
      ORDER BY child.updated_at DESC
      LIMIT 50
    `)

    const results: ProviderSubAgent[] = []
    for (const row of stmt.all(providerSessionId)) {
      const parsed = resolveCodexSubAgentRow(row as {
        id?: string
        title?: string
        edge_status?: string | null
        updated_at?: number | null
        created_at?: number | null
        agent_nickname?: string | null
        agent_role?: string | null
        source?: string | null
        parent_thread_id?: string | null
      })
      if (parsed) results.push(parsed)
    }
    return results
  } catch {
    return []
  } finally {
    stateDb.close()
  }
}

async function listCodexThreadsForCwd(
  cwd: string
): Promise<Array<{ id: string; created_at: number; updated_at: number }>> {
  const stateDb = await openReadableCodexStateDb()
  if (!stateDb) return []
  const wantedCwd = normalizeComparablePath(cwd)

  try {
    const matches: CodexThreadIdentity[] = []
    for (const row of readCodexRootIdentities(stateDb)) {
      if (row.id && row.cwd && normalizeComparablePath(row.cwd) === wantedCwd) matches.push(row)
    }
    return matches
  } catch {
    return []
  } finally {
    stateDb.close()
  }
}

export async function findCodexThreadIdForCwd(
  cwd: string,
  anchorAt?: number | null
): Promise<string | null> {
  const matches = await listCodexThreadsForCwd(cwd)
  return selectCodexThreadForAnchor(matches, anchorAt)
}

export async function findStrictCodexThreadIdForCwd(
  cwd: string,
  anchorAt?: number | null
): Promise<string | null> {
  const matches = await listCodexThreadsForCwd(cwd)
  return selectStrictCodexThreadForAnchor(matches, anchorAt)
}

export async function codexThreadBelongsToCwd(threadId: string, cwd: string): Promise<boolean> {
  const stateDb = await openReadableCodexStateDb()
  if (!stateDb) return false
  try {
    const threadCwd = getCodexRootThreadCwd(stateDb, threadId)
    return !!threadCwd && normalizeComparablePath(threadCwd) === normalizeComparablePath(cwd)
  } finally {
    stateDb.close()
  }
}

export async function resolveCodexThreadForSession(
  { db, pty }: Pick<HandlerServices, 'db' | 'pty'>,
  sessionId: string
): Promise<{ id: string | null; source: Exclude<CodexSessionIdentitySource, 'live-output' | 'exit-output'> | null }> {
  const session = db.getSession(sessionId)
  if (!session) return { id: null, source: null }

  const cwd = resolveSessionWorkingDirectory(db, session, { allowProjectFallback: true })
  if (!cwd) return { id: null, source: null }

  const recoveryAnchor = getCodexRecoveryAnchor(session)
  const storedThreadId = session.provider_session_id as string | undefined
  const scrollbackThreadId = extractCodexThreadIdFromOutput(pty.scrollback.getScrollback(sessionId))
  if (scrollbackThreadId && await codexThreadBelongsToCwd(scrollbackThreadId, cwd)) {
    return { id: scrollbackThreadId, source: 'scrollback' }
  }

  if (storedThreadId && await codexThreadBelongsToCwd(storedThreadId, cwd)) {
    return { id: storedThreadId, source: 'stored' }
  }

  const strictRecoveredThreadId =
    !storedThreadId && !session.provider_session_captured_at
      ? await findStrictCodexThreadIdForCwd(cwd, recoveryAnchor)
      : null
  if (strictRecoveredThreadId) {
    return {
      id: strictRecoveredThreadId,
      source: storedThreadId ? 'resume-discovery' : 'cwd-recovery'
    }
  }

  return { id: null, source: null }
}

export async function reconcileCodexSessions(
  db: DatabaseService
): Promise<{ checked: number; updated: number }> {
  const sessions = db.listSessions().filter((session: any) =>
    session?.provider === 'codex' &&
    session?.type !== 'quick-terminal' &&
    session?.status !== 'deleted'
  )

  if (!sessions.length) return { checked: 0, updated: 0 }
  const sessionsPerCwd = new Map<string, number>()
  for (const session of sessions) {
    if (session.status === 'archived' || !session.worktree_path) continue
    const cwd = normalizeComparablePath(session.worktree_path)
    sessionsPerCwd.set(cwd, (sessionsPerCwd.get(cwd) || 0) + 1)
  }
  const stateDb = await openReadableCodexStateDb()
  if (!stateDb) return { checked: 0, updated: 0 }
  const threadsByCwd = new Map<string, CodexThreadIdentity[]>()
  const cwdByThreadId = new Map<string, string>()
  try {
    for (const thread of readCodexRootIdentities(stateDb)) {
      if (!thread.id || !thread.cwd) continue
      const cwd = normalizeComparablePath(thread.cwd)
      cwdByThreadId.set(thread.id, cwd)
      const group = threadsByCwd.get(cwd)
      if (group) group.push(thread)
      else threadsByCwd.set(cwd, [thread])
      if (cwdByThreadId.size % 512 === 0) await new Promise<void>(resolve => setImmediate(resolve))
    }
  } finally {
    stateDb.close()
  }

  let updated = 0
  for (const original of sessions) {
    // Let pending window events and terminal input run between session updates.
    await new Promise<void>(resolve => setImmediate(resolve))
    const session = db.getSession(original.id)
    if (!session || session.status === 'deleted' || session.provider_session_id !== original.provider_session_id ||
        session.started_at !== original.started_at || session.resume_status !== original.resume_status) continue
    const cwd = resolveSessionWorkingDirectory(db, session, { allowProjectFallback: true })
    if (!cwd) continue

    const storedThreadId = session.provider_session_id as string | undefined
    const normalizedCwd = normalizeComparablePath(cwd)
    if (storedThreadId && cwdByThreadId.get(storedThreadId) === normalizedCwd) {
      if ((session.resume_status as string | undefined) !== 'ready') {
        markSessionResumeState(db, session.id, 'ready', null)
      }
      continue
    }

    if (!storedThreadId && !session.provider_session_captured_at) {
      const strictRecoveredThreadId = selectStrictCodexThreadForAnchor(
        threadsByCwd.get(normalizedCwd) || [],
        getCodexRecoveryAnchor(session)
      )
      if (strictRecoveredThreadId) {
        persistCodexSessionIdentity(
          db,
          session.id,
          strictRecoveredThreadId,
          storedThreadId ? 'resume-discovery' : 'cwd-recovery'
        )
        updated++
        continue
      }
    }

    const cwdSessionCount = session.worktree_path ? sessionsPerCwd.get(normalizeComparablePath(session.worktree_path)) || 0 : 0
    const canRecover = !!session.worktree_path && cwdSessionCount <= (session.status === 'archived' ? 0 : 1)
    const reason = storedThreadId
      ? 'Stored Codex thread identity is no longer valid for this working directory.'
      : canRecover
        ? 'Codex thread identity is missing for this session.'
        : 'Codex thread identity is missing and this session shares a working directory with other sessions.'
    if (session.resume_status !== 'degraded' || session.resume_reason !== reason) {
      markSessionResumeState(db, session.id, 'degraded', reason)
    }
  }

  return { checked: sessions.length, updated }
}

export async function scanImportableSessions(
  { db }: Pick<HandlerServices, 'db'>,
  projectId?: string
): Promise<ExternalSessionImportCandidate[]> {
  const projects = db.listProjects()
  const targetProject = projectId ? db.getProject(projectId) : null
  const targetPath = targetProject ? projectPathKey(targetProject.path) : null
  const transcriptProjects = targetProject ? [targetProject] : projects
  const projectsByPath = new Map<string, { id: string; path: string; name: string }>()
  for (const project of transcriptProjects) {
    const key = projectPathKey(project.path)
    if (!projectsByPath.has(key)) projectsByPath.set(key, project)
  }
  const existingSessions = db.listSessions().filter((session: any) => session.status !== 'deleted')
  const existingClaudeIds = new Set(
    existingSessions
      .map((session: any) => session.claude_session_id as string | undefined)
      .filter((value): value is string => !!value)
  )
  const existingProviderIds = new Set(
    existingSessions
      .map((session: any) => session.provider_session_id as string | undefined)
      .filter((value): value is string => !!value)
  )

  const candidates: ExternalSessionImportCandidate[] = []
  const seenCandidateIds = new Set<string>()
  // Provider histories can contain many conversations in the same folder.
  // Cache only for this scan. The folder may change before the user imports.
  const directories = new Map<string, boolean>()
  const importDirectoryKey = async (cwd: string) => {
    if (!cwd?.trim()) return null
    const key = projectPathKey(cwd)
    if (targetPath && targetPath !== key) return null
    if (!directories.has(key)) directories.set(key, (await statProjectPath(cwd))?.isDirectory() ?? false)
    return directories.get(key) ? key : null
  }

  for (const runner of getProviderRunners()) {
    if (!runner.sessionBackend) continue
    const linked = new Set(existingSessions.filter((session: any) => session.provider === runner.id).map((session: any) => session.provider_session_id))
    for (const entry of runner.sessionBackend.discover()) {
      if (linked.has(entry.id)) continue
      const key = await importDirectoryKey(entry.cwd)
      if (!key) continue
      const project = projectsByPath.get(key)
      candidates.push({
        id: `${runner.id}:${entry.id}`, provider: runner.id, providerSessionId: entry.id,
        title: entry.title, cwd: entry.cwd, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
        branch: await detectBranchForPath(entry.cwd), model: entry.model,
        projectId: project?.id || null, projectName: project?.name || path.basename(entry.cwd),
        projectPath: project?.path || entry.cwd, willCreateProject: !project
      })
    }
  }

  const claudeTranscriptSessionsByCwd = new Map<string, ReturnType<typeof readClaudeTranscriptSessions>>()
  const getClaudeTranscriptSessions = (cwd: string) => {
    const normalizedCwd = projectPathKey(cwd)
    const existing = claudeTranscriptSessionsByCwd.get(normalizedCwd)
    if (existing) return existing
    const sessions = readClaudeTranscriptSessions(cwd)
    claudeTranscriptSessionsByCwd.set(normalizedCwd, sessions)
    return sessions
  }

  for (const runtimeSession of readClaudeRuntimeSessions()) {
    const cwd = String(runtimeSession.cwd)
    if (existingClaudeIds.has(runtimeSession.sessionId)) continue
    const key = await importDirectoryKey(cwd)
    if (!key) continue
    const project = projectsByPath.get(key)
    const branch = await detectBranchForPath(cwd)
    const transcriptTitle =
      getClaudeTranscriptSessions(cwd).find((entry) => entry.sessionId === runtimeSession.sessionId)?.title || ''
    const candidateId = `claude:${runtimeSession.sessionId}`
    if (seenCandidateIds.has(candidateId)) continue
    candidates.push({
      id: candidateId,
      provider: 'claude',
      providerSessionId: runtimeSession.sessionId,
      title: transcriptTitle || branch || path.basename(cwd),
      cwd,
      createdAt: runtimeSession.startedAt || 0,
      updatedAt: runtimeSession.startedAt || null,
      branch,
      model: '',
      projectId: project?.id || null,
      projectName: (project?.name as string | undefined) || path.basename(cwd),
      projectPath: project?.path as string || cwd,
      willCreateProject: !project
    })
    seenCandidateIds.add(candidateId)
  }

  for (const project of transcriptProjects) {
    const cwd = project.path as string
    if (!await importDirectoryKey(cwd)) continue

    const branch = await detectBranchForPath(cwd)
    for (const transcriptSession of getClaudeTranscriptSessions(cwd)) {
      if (existingClaudeIds.has(transcriptSession.sessionId)) continue

      const candidateId = `claude:${transcriptSession.sessionId}`
      if (seenCandidateIds.has(candidateId)) continue

      candidates.push({
        id: candidateId,
        provider: 'claude',
        providerSessionId: transcriptSession.sessionId,
        title: transcriptSession.title || branch || path.basename(cwd),
        cwd,
        createdAt: transcriptSession.updatedAt || 0,
        updatedAt: transcriptSession.updatedAt || null,
        branch,
        model: '',
        projectId: project.id as string,
        projectName: (project.name as string | undefined) || path.basename(cwd),
        projectPath: project.path as string || cwd,
        willCreateProject: false
      })
      seenCandidateIds.add(candidateId)
    }
  }

  const stateDb = await openReadableCodexStateDb()
  if (stateDb) {
    try {
      for (const record of prepareCodexRootThreads(stateDb).all()) {
        const row = record as {
          id?: string
          cwd?: string
          title?: string
          created_at?: number
          updated_at?: number
          model?: string
        }
        if (!row.id || !row.cwd) continue
        const cwd = String(row.cwd).replace(/^\\\\\?\\/, '')
        if (existingProviderIds.has(String(row.id))) continue
        const key = await importDirectoryKey(cwd)
        if (!key) continue
        const project = projectsByPath.get(key)
        const branch = await detectBranchForPath(cwd)
        candidates.push({
          id: `codex:${row.id}`,
          provider: 'codex',
          providerSessionId: String(row.id),
          title: String(row.title || '').trim() || branch || path.basename(cwd),
          cwd,
          createdAt: Number(row.created_at || 0),
          updatedAt: Number(row.updated_at || 0) || null,
          branch,
          model: String(row.model || ''),
          projectId: project?.id || null,
          projectName: (project?.name as string | undefined) || path.basename(cwd),
          projectPath: project?.path as string || cwd,
          willCreateProject: !project
        })
      }
    } finally {
      stateDb.close()
    }
  }

  candidates.sort((left, right) => {
    const leftStamp = normalizeTimestampForSort(left.updatedAt || left.createdAt || 0)
    const rightStamp = normalizeTimestampForSort(right.updatedAt || right.createdAt || 0)
    return rightStamp - leftStamp
  })

  return candidates
}

export async function importExternalSessions(
  services: Pick<HandlerServices, 'db'>,
  candidateIds: string[]
): Promise<any[]> {
  const { db } = services
  const available = await scanImportableSessions(services)
  const selected = available.filter((candidate) => candidateIds.includes(candidate.id))
  const imported: any[] = []

  for (const candidate of selected) {
    const sessionBackend = getProviderRunner(candidate.provider).sessionBackend
    if (sessionBackend && !sessionBackend.validate(candidate.providerSessionId, candidate.cwd)) continue
    let providerSessionId: string | undefined
    let providerSessionValidatedAt: number | null = null
    let providerSessionSource: string | undefined
    let resumeStatus: string | null = null
    let resumeReason: string | null = null

    if (sessionBackend) {
      providerSessionId = candidate.providerSessionId
      providerSessionValidatedAt = Math.floor(Date.now() / 1000)
      providerSessionSource = 'import-validated'
      resumeStatus = 'ready'
    } else if (candidate.provider === 'codex') {
      const importedState = await getImportedCodexSessionState(candidate.providerSessionId, candidate.cwd)
      providerSessionId = importedState.providerSessionId
      providerSessionValidatedAt = importedState.providerSessionValidatedAt
      providerSessionSource = importedState.providerSessionSource
      resumeStatus = importedState.resumeStatus
      resumeReason = importedState.resumeReason
    } else if (candidate.provider === 'claude') {
      resumeStatus = 'ready'
    }

    // Recheck after asynchronous provider validation. Skip only unavailable
    // folders, keeping the result list accurate even for a partially valid batch.
    let projectId = candidate.projectId
    if (projectId) {
      if (!(await statProjectPath(candidate.cwd))?.isDirectory()) continue
    } else {
      try {
        const project = await addProjectByPath(services, candidate.projectPath, candidate.projectName)
        projectId = project?.id
      } catch (error) {
        if (error instanceof ProjectPathError) continue
        throw error
      }
    }
    if (!projectId) continue
    const importedSession = db.addSession({
      id: uuidv4(),
      project_id: projectId,
      name: deriveImportedSessionName(candidate),
      branch: candidate.branch,
      worktree_path: candidate.cwd,
      status: 'idle',
      claude_session_id: candidate.provider === 'claude' ? candidate.providerSessionId : undefined,
      provider_session_id: providerSessionId,
      started_at: candidate.createdAt || undefined,
      provider_session_captured_at: candidate.createdAt || null,
      provider_session_validated_at: providerSessionValidatedAt,
      provider_session_source: providerSessionSource,
      resume_status: resumeStatus,
      resume_reason: resumeReason,
      provider: candidate.provider,
      model: candidate.model || ''
    })
    imported.push(importedSession)
  }

  return imported
}

function ensureClaudeTrust(cwd: string): void {
  const key = cwd.replace(/\\/g, '/')
  const configPath = path.join(os.homedir(), '.claude.json')
  const data = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
    : {}
  if (!data.projects) data.projects = {}
  if (data.projects[key]?.hasTrustDialogAccepted) return
  data.projects[key] = {
    ...(data.projects[key] || {}),
    allowedTools: [],
    hasTrustDialogAccepted: true
  }
  fs.writeFileSync(configPath, JSON.stringify(data, null, 2))
}

// ── Resume failure detection ────────────────────────────────
//
// Tracks sessions/agents spawned via --continue or --resume so we can detect early exits
// (e.g. "No conversation found to continue") and notify the renderer.

/** Map of sessionId → timestamp when resume was initiated */
const resumeTimestamps = new Map<string, number>()

/** Threshold in ms — exits faster than this after a resume are considered failures */
const EARLY_EXIT_THRESHOLD = 8000

/** Patterns in Claude Code output that indicate a failed resume */
const RESUME_FAILURE_PATTERNS = [
  'No conversation found',
  'no conversation found',
  'Could not find conversation',
  'could not find conversation',
  'No saved session found with ID'
]

/**
 * Mark a session as having just been resumed via --resume/--continue.
 * Called from resumeSession/resumeAgent.
 */
function trackResume(sessionId: string): void {
  resumeTimestamps.set(sessionId, Date.now())
}

/**
 * Check whether an exiting session was a failed resume.
 * Returns the failure reason if detected, or null.
 */
export function checkResumeFailed(sessionId: string, scrollback: string, stopRequested: boolean): string | null {
  const resumeTime = resumeTimestamps.get(sessionId)
  resumeTimestamps.delete(sessionId)
  if (!resumeTime || stopRequested) return null

  const elapsed = Date.now() - resumeTime
  if (elapsed > EARLY_EXIT_THRESHOLD) return null

  for (const pattern of RESUME_FAILURE_PATTERNS) {
    if (scrollback.includes(pattern)) {
      return 'No conversation found to continue'
    }
  }

  // Still an early exit even without a known pattern
  if (elapsed < 3000) {
    return 'Session exited immediately after resume'
  }

  return null
}

/**
 * Schedule enabling Remote Control on a Claude Code session.
 * Waits for Claude Code to initialize, then sends the /remote-control command.
 */
function enableRemoteControl(ptyService: PTYService, sessionId: string): void {
  setTimeout(() => {
    if (ptyService.isRunning(sessionId)) {
      ptyService.write(sessionId, '/remote-control\n')
    }
  }, 3000)
}

// ── Project handlers ────────────────────────────────────────

export function listProjects({ db }: HandlerServices): any[] {
  return db.listProjects()
}

export class ProjectPathError extends Error {}

function projectPathKey(folder: string): string {
  const resolved = path.resolve(folder)
  return process.platform === 'win32' ? path.toNamespacedPath(resolved).toLowerCase() : resolved
}

async function statProjectPath(folder: string) {
  return folder ? fs.promises.stat(folder).catch(() => null) : null
}

export async function addProjectByPath(
  { db }: Pick<HandlerServices, 'db'>,
  projectPath: string,
  customName?: string
): Promise<any> {
  const folder = typeof projectPath === 'string' && projectPath.trim() ? path.resolve(projectPath) : ''
  const info = await statProjectPath(folder)
  if (!info) throw new ProjectPathError('Choose an existing folder you can access.')
  if (!info.isDirectory()) throw new ProjectPathError('Select a folder to add as a project.')

  // Check after the async validation so concurrent adds see the first insert.
  const key = projectPathKey(folder)
  const existing = db.listProjects().find((p) => projectPathKey(p.path) === key)
  if (existing) return existing
  const name = (typeof customName === 'string' && customName.trim()) || path.basename(folder) || folder
  return db.addProject(uuidv4(), name, folder)
}

export function updateProject(
  { db }: HandlerServices,
  id: string,
  updates: any
): any {
  return db.updateProject(id, updates)
}

export function removeProject(
  { db, pty }: HandlerServices,
  id: string
): void {
  const pending = pendingTerminalActions.get(pty)
  if (db.listSessions(id).some(s => pty.isRunning(s.id) || pending?.has(s.id))) {
    throw new SessionCleanupError('Stop the running sessions and terminals in this project before removing it.')
  }
  db.removeProject(id)
}

export async function syncWorktrees(
  { db }: HandlerServices,
  projectId: string
): Promise<{ created: number; removed: number }> {
  const project = db.getProject(projectId)
  if (!project) throw new Error('Project not found')

  const repoName = path.basename(project.path as string)
  const workspacesDir = path.join(os.homedir(), '.sorcerer', 'workspaces', repoName)
  if (!fs.existsSync(workspacesDir)) return { created: 0, removed: 0 }

  // Get existing session worktree paths from DB
  const dbSessions = db.listSessions(projectId)
  const dbPaths = new Set(dbSessions.map((s: any) => s.worktree_path))

  // Scan filesystem for valid worktree directories
  let created = 0
  const entries = fs.readdirSync(workspacesDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dirPath = path.join(workspacesDir, entry.name)
    if (dbPaths.has(dirPath)) continue // already registered

    // Verify it's a valid git worktree (has .git file or directory)
    const gitPath = path.join(dirPath, '.git')
    if (!fs.existsSync(gitPath)) continue

    // Get branch name from worktree
    const git = simpleGit(dirPath)
    let branch: string
    try {
      branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim()
    } catch {
      continue // skip broken worktrees
    }

    const id = uuidv4()
    db.addSession({
      id,
      project_id: projectId,
      name: entry.name,
      branch,
      worktree_path: dirPath,
      status: 'idle'
    })
    created++
  }

  // Clean stale: DB sessions whose worktree_path doesn't exist
  let removed = 0
  for (const session of dbSessions) {
    if (session.worktree_path === project.path) continue // main repo session
    if (session.type === 'quick-terminal') continue
    if (!fs.existsSync(session.worktree_path as string)) {
      db.removeSession(session.id)
      removed++
    }
  }

  return { created, removed }
}

// The dialog and launch must agree about isolation, including repositories
// with packed refs and linked worktrees whose .git marker is a file.
async function inspectProjectGit(projectPath: string): Promise<{ hasGit: boolean; hasCommits: boolean }> {
  try {
    await fs.promises.lstat(path.join(projectPath, '.git'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    // Avoid treating a missing project directory as an ordinary folder.
    await fs.promises.access(projectPath)
    return { hasGit: false, hasCommits: false }
  }

  try {
    await promisify(execFile)('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], {
      cwd: projectPath, windowsHide: true, timeout: 5000
    })
    return { hasGit: true, hasCommits: true }
  } catch (error) {
    // An unborn HEAD exits 1. Other failures must not silently bypass isolation.
    if ((error as { code?: number }).code === 1) return { hasGit: true, hasCommits: false }
    throw new Error('Could not check Git in this project. Verify the repository and Git installation.', { cause: error })
  }
}

export async function checkProjectGit({ db }: Pick<HandlerServices, 'db'>, projectId: string) {
  const project = db.getProject(projectId)
  if (!project) return { hasGit: false, hasCommits: false }
  return inspectProjectGit(project.path)
}

export async function getProjectGitStatus(
  _services: HandlerServices,
  projectPath: string
): Promise<{
  branch: string
  dirty: boolean
  modified: number
  staged: number
  untracked: number
  ahead: number
  behind: number
  lastCommit: string | null
  lastCommitDate: string | null
} | null> {
  try {
    const git = simpleGit(projectPath)
    const [branch, status, log] = await Promise.all([
      git.revparse(['--abbrev-ref', 'HEAD']).catch(() => 'unknown'),
      git.status(),
      git.log({ maxCount: 1 }).catch(() => null)
    ])

    // Ahead/behind from tracking branch
    let ahead = 0
    let behind = 0
    try {
      const tracking = status.tracking
      if (tracking) {
        ahead = status.ahead
        behind = status.behind
      }
    } catch { /* no tracking */ }

    return {
      branch: branch.trim(),
      dirty: !status.isClean(),
      modified: status.modified.length + status.renamed.length,
      staged: status.staged.length,
      untracked: status.not_added.length,
      ahead,
      behind,
      lastCommit: log?.latest?.message || null,
      lastCommitDate: log?.latest?.date || null
    }
  } catch {
    return null
  }
}

// ── Session handlers ────────────────────────────────────────

export function listSessions(
  { db }: HandlerServices,
  projectId?: string
): any[] {
  return db.listSessions(projectId)
}

export async function createSession(
  { db, pty, worktree }: HandlerServices,
  projectId: string,
  sessionName: string,
  useMainRepo?: boolean,
  bypassPermissions?: boolean,
  remoteControl?: boolean,
  provider?: string,
  model: string = ''
): Promise<any> {
  const resolvedProvider = provider || await getDefaultProviderId(db)
  const resolvedModel = await resolveLaunchModel(db, resolvedProvider, model)
  console.log('[session:create] Starting:', { projectId, sessionName, useMainRepo, remoteControl })
  const project = db.getProject(projectId)
  if (!project) throw new Error('Project not found')
  console.log('[session:create] Project found:', project.path)

  let worktreePath: string
  let branch: string

  const { hasGit, hasCommits } = await inspectProjectGit(project.path)

  if (!hasGit || !hasCommits || useMainRepo) {
    // Work directly in the project directory — no worktree
    worktreePath = project.path as string
    if (hasCommits) {
      try {
        branch = (await simpleGit(project.path as string).revparse(['--abbrev-ref', 'HEAD'])).trim()
      } catch { branch = 'main' }
    } else {
      branch = ''
    }
    console.log('[session:create] Using project dir:', { worktreePath, branch, hasGit, hasCommits })
  } else {
    // Create git worktree
    const result = await worktree.create(project.path, sessionName)
    worktreePath = result.worktreePath
    branch = result.branch
    console.log('[session:create] Worktree created:', { worktreePath, branch })
  }

  // Create session record with a pinned conversation ID (for Claude)
  const id = uuidv4()
  const claudeSessionId = uuidv4()
  const skipPerms = bypassPermissions !== false  // default true
  const rc = remoteControl ? 1 : 0
  const startedAt = Math.floor(Date.now() / 1000)
  const initialResumeState = getInitialResumeState(resolvedProvider)
  const runner = getProviderRunner(resolvedProvider)
  const sessionPlan = await runner.sessionBackend?.fresh()
  if (pty.launchesBlocked || !db.getProject(projectId)) throw new Error('The project is no longer available to start a session.')
  const session = db.addSession({
    id,
    project_id: projectId,
    name: sessionName,
    branch,
    worktree_path: worktreePath,
    bypass_permissions: skipPerms ? 1 : 0,
    remote_control: rc,
    claude_session_id: claudeSessionId,
    provider_session_id: sessionPlan?.id,
    started_at: startedAt,
    provider_session_captured_at: null,
    provider_session_validated_at: null,
    provider_session_source: sessionPlan ? 'allocated' : undefined,
    resume_status: initialResumeState.status,
    resume_reason: initialResumeState.reason,
    provider: resolvedProvider,
    model: resolvedModel
  })
  console.log('[session:create] Session saved:', { id, claudeSessionId, status: session?.status })

  ensureProviderTrust(resolvedProvider, worktreePath)

  const args = runner.getArgs({
    bypassPermissions: skipPerms,
    model: resolvedModel
  })

  if (sessionPlan) args.push(...sessionPlan.args)

  // Add provider-specific session pinning
  if (resolvedProvider === 'claude') {
    args.push('--session-id', claudeSessionId)
  }

  await pty.spawn(id, worktreePath, {
    command: runner.resolveBinary(),
    args,
    env: runner.getEnv(id)
  })
  const pid = pty.getPid(id)
  console.log(`[session:create] ${resolvedProvider} spawned, pid:`, pid)
  const launched = pid ? await persistTerminalLaunch(pty, id, () => db.updateSession(id, { pid })) : session

  // Enable Remote Control if requested (only if provider supports it via /remote-control)
  if (remoteControl && provider === 'claude') {
    enableRemoteControl(pty, id)
  }

  // Push branch to remote on creation (fire-and-forget) — skip for main repo / non-git / empty repo sessions
  if (hasCommits && !useMainRepo) {
    worktree.pushBranch(project.path, branch).then((r) => {
      if (r.pushed) console.log('[session:create] Branch pushed to remote')
      else console.log('[session:create] Push skipped:', r.error)
    })
  }

  return launched
}

export async function spawnShell(
  { db, pty }: HandlerServices,
  sessionId: string,
  cwd: string
): Promise<{ pid: number | undefined }> {
  if (pendingTerminalActions.get(pty)?.has(sessionId)) throw new Error('This terminal is busy.')
  // Spawn a plain shell session (no worktree needed)
  if (db.getAgent(sessionId)) requireStandaloneAgents(db)
  await pty.spawn(sessionId, cwd)
  const pid = pty.getPid(sessionId)
  return { pid }
}

export async function createQuickTerminal(
  { db, pty }: HandlerServices,
  sourceSessionId: string
): Promise<any> {
  if (pendingTerminalActions.get(pty)?.has(sourceSessionId)) throw new Error('This session is busy.')
  const source = db.getSession(sourceSessionId)
  if (!source) throw new Error('Source session not found')

  // Generate unique name: "Terminal", "Terminal (2)", etc.
  const projectSessions = db.listSessions(source.project_id as string)
  const terminalNames = projectSessions
    .filter((s: any) => s.type === 'quick-terminal' && s.status !== 'deleted')
    .map((s: any) => s.name as string)
  let name = 'Terminal'
  if (terminalNames.includes(name)) {
    let n = 2
    while (terminalNames.includes(`Terminal (${n})`)) n++
    name = `Terminal (${n})`
  }

  const id = uuidv4()
  const startedAt = Math.floor(Date.now() / 1000)
  const session = db.addSession({
    id,
    project_id: source.project_id as string,
    name,
    branch: source.branch as string,
    worktree_path: source.worktree_path as string,
    type: 'quick-terminal',
    parent_session_id: sourceSessionId,
    started_at: startedAt
  })

  // Spawn plain shell (no command = default shell)
  await pty.spawn(id, source.worktree_path as string)
  const pid = pty.getPid(id)
  return pid ? persistTerminalLaunch(pty, id, () => db.updateSession(id, { pid })) : session
}

export function renameSession(
  { db }: HandlerServices,
  sessionId: string,
  newName: string
): any {
  db.updateSession(sessionId, { name: newName })
  return db.getSession(sessionId)
}

export function killSession(
  { db, pty }: HandlerServices,
  sessionId: string
): void {
  pty.kill(sessionId)
  db.updateSession(sessionId, { status: 'idle', pid: null })
}

export function archiveSession(services: HandlerServices, sessionId: string): Promise<void> {
  return runTerminalAction(services, sessionId, archiveStoppedSession)
}

async function archiveStoppedSession(
  { db, pty, worktree }: HandlerServices,
  sessionId: string
): Promise<void> {
  // Exit handlers persist idle status and the final output before archiving.
  await pty.killSessionAndWait(sessionId)

  const session = db.getSession(sessionId)

  // Quick terminals: just kill and delete — no archiving
  if (session && session.type === 'quick-terminal') {
    db.removeSession(sessionId)
    return
  }

  if (session) {
    const project = db.getProject(session.project_id)
    const isMainRepo = project && session.worktree_path === project.path

    // Auto-commit dirty work (non-destructive — worktree stays alive) — skip for main repo
    if (!isMainRepo && session.worktree_path && fs.existsSync(session.worktree_path as string)) {
      const commitResult = await worktree.autoCommit(session.worktree_path as string)
      if (commitResult.committed) {
        console.log('[session:archive] Auto-committed:', commitResult.message)
      }
    }

    // Push to remote (fire-and-forget) — skip for main repo
    if (!isMainRepo && project && session.branch) {
      worktree.pushBranch(project.path as string, session.branch as string).then((r) => {
        if (r.pushed) console.log('[session:archive] Pushed to remote')
        else console.log('[session:archive] Push skipped:', r.error)
      })
    }
  }

  db.updateSession(sessionId, {
    status: 'archived',
    pid: null,
    archived_at: Math.floor(Date.now() / 1000)
  })
}

// Only fixed, user-facing messages from cleanup are safe to return over RPC.
export class SessionCleanupError extends Error {}

// Workspace never stops a process. A remote window can start a session or
// change its worktree between opening the confirmation and submitting it.
function checkWorkspaceTarget({ db, pty }: HandlerServices, { action, projectPath, target }: WorkspaceCommand) {
  const session: Session | undefined = db.getSession(target.id)
  const project = session && db.getProject(session.project_id)
  if (!session || !project || project.path !== projectPath ||
    !sameWorkspaceTarget(session, target) ||
    (session.status !== 'idle' && session.status !== 'archived') || pty.isRunning(session.id)) {
    throw new SessionCleanupError('This session changed or is running. Refresh Workspace and try again.')
  }
  if (action === 'restore' && session.status === 'archived') return
  if (action === 'archive' && (session.status !== 'idle' || session.type === 'quick-terminal')) {
    throw new SessionCleanupError('Only idle sessions can be archived.')
  }
  if (action !== 'archive' && action !== 'delete') throw new SessionCleanupError('Invalid Workspace action.')
  if (action === 'archive') checkSessionDependents(db, session.id)
}

function checkSessionDependents(db: DatabaseService, sessionId: string, folderToRemove?: string) {
  const others = db.listSessionLocations().filter(s => s.id !== sessionId)
  if (others.some(s => s.parent_session_id === sessionId)) {
    throw new SessionCleanupError('Close the attached terminals before managing this session.')
  }
  if (folderToRemove) {
    const inside = (candidate: string) => {
      const relative = path.relative(folderToRemove, candidate)
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    }
    if (others.some(s => s.worktree_path && inside(s.worktree_path)) || db.listProjects().some(p => inside(p.path))) {
      throw new SessionCleanupError('Another session or project uses this worktree. Archive the session to keep the files.')
    }
  }
}

export function manageWorkspaceSession(services: HandlerServices, command: WorkspaceCommand): Promise<Session | null> {
  const { action, target } = command
  return runTerminalAction(services, target.id, async ({ db }, id) => {
    const check = () => checkWorkspaceTarget(services, command)
    check()
    if (action === 'delete') {
      await removeSessionAndWorkspace(services, id, check)
      return null
    }
    // Organizing stopped work is a local metadata change. The separate
    // stop-and-archive command still handles saving a running worktree.
    const archive = action === 'archive'
    return db.updateSession(id, {
      status: archive ? 'archived' : 'idle',
      pid: null,
      archived_at: archive ? Math.floor(Date.now() / 1000) : null
    })
  })
}

export function deleteSession(services: HandlerServices, sessionId: string): Promise<void> {
  return runTerminalAction(services, sessionId, removeSessionAndWorkspace)
}

async function removeSessionAndWorkspace(
  { db, pty, worktree }: HandlerServices,
  sessionId: string,
  checkConfirmation?: () => void
): Promise<void> {
  const session: Session | undefined = db.getSession(sessionId)
  if (!session) return
  const project = db.getProject(session.project_id)
  const terminal = session.type === 'quick-terminal'
  const folder = !terminal && session.worktree_path !== project?.path ? session.worktree_path : undefined
  if (session.worktree_path && workspaceContainsRuntime(session.worktree_path) && (folder || pty.isRunning(sessionId))) {
    throw new SessionCleanupError('Sorcerer is running from this workspace. Start Sorcerer from another location before deleting the session.')
  }

  // Check both entry points before stopping a terminal or writing to Git. A
  // sidebar deletion can stop its own process, but never an attached one.
  const recheck = () => {
    checkConfirmation?.()
    if (terminal) return
    const current = db.getSession(sessionId)
    if (!project || !current || current.project_id !== session.project_id || current.type !== session.type ||
      current.branch !== session.branch || current.worktree_path !== session.worktree_path ||
      db.getProject(session.project_id)?.path !== project.path) {
      throw new SessionCleanupError('The session or project changed. Check the session before deleting it.')
    }
    checkSessionDependents(db, sessionId, folder)
  }
  const verifyWorktree = async (checkout: string) => {
    try {
      await worktree.assertSessionWorktree(project.path, checkout, session.branch)
    } catch {
      throw new SessionCleanupError('Cannot confirm the original worktree and branch. Check the checkout or archive the session instead.')
    }
  }
  recheck()
  const stop = pty.isRunning(sessionId)
  const hasWorktree = folder && fs.existsSync(folder)
  if (hasWorktree) {
    await verifyWorktree(folder)
    recheck()
  }
  if (stop) {
    await pty.killSessionAndWait(sessionId)
    if (hasWorktree) await verifyWorktree(folder)
    recheck()
  }

  // Quick terminals, direct project sessions and missing worktrees only
  // need their database records removed. Do not touch Git in those cases.
  if (hasWorktree) {
    const commitResult = await worktree.autoCommit(folder)
    if (commitResult.committed) console.log('[session:delete] Auto-committed:', commitResult.message)
    if (!(await simpleGit(folder).status()).isClean()) {
      throw new SessionCleanupError('Could not commit all changes. The session and workspace were kept. Check Git status before deleting.')
    }

    const pushResult = await worktree.pushBranch(project.path, session.branch)
    if (pushResult.pushed) {
      console.log('[session:delete] Pushed to remote before deletion')
    } else {
      console.log('[session:delete] Push skipped:', pushResult.error)
    }

    // The backup may have taken several seconds. Protect changes made in
    // the meantime, including a newly attached terminal or another checkout.
    await verifyWorktree(folder)
    if (!(await simpleGit(folder).status()).isClean()) {
      throw new SessionCleanupError('The worktree changed while saving. Check your changes and try again.')
    }
    recheck()
  }

  // Persist deletion first. A database failure must leave the checkout intact.
  try { db.removeSession(sessionId) } catch (err: any) {
    throw new Error(`Could not save the session deletion. The workspace and branch were kept. Restart Sorcerer and try again. ${err?.message || ''}`)
  }

  // Preserve the branch as a recovery path even if the push failed.
  if (hasWorktree && fs.existsSync(folder)) {
    try {
      await worktree.remove(project.path, folder)
      if (fs.existsSync(folder)) throw new Error('Workspace still exists')
    } catch (err) {
      console.error('[session:delete] Git worktree removal failed:', err)
      throw new SessionCleanupError('The session was deleted, but workspace cleanup failed. The branch was kept. Check the worktree for remaining files.')
    }
  }
}

const pendingTerminalActions = new WeakMap<PTYService, Set<string>>()

function runTerminalAction<T>(
  services: HandlerServices,
  id: string,
  action: (services: HandlerServices, id: string) => Promise<T>
): Promise<T> {
  let pending = pendingTerminalActions.get(services.pty)
  if (!pending) {
    pending = new Set()
    pendingTerminalActions.set(services.pty, pending)
  }
  if (pending.has(id)) return Promise.reject(new Error('This terminal is already starting or being archived.'))
  if (services.pty.launchesBlocked) return Promise.reject(new Error('Sorcerer is preparing to restart.'))
  pending.add(id)
  return action(services, id).finally(() => pending.delete(id))
}

// Provider discovery and conversation lookup can yield while another window
// deletes, archives, or launches the same terminal, or an update begins.
function assertLaunchTarget(db: DatabaseService, pty: PTYService, kind: 'session' | 'agent', id: string): void {
  if (pty.launchesBlocked) throw new Error('Sorcerer is preparing to restart.')
  if (pty.isRunning(id)) throw new Error('This terminal has already started.')
  const row = kind === 'session' ? db.getSession(id) : db.getAgent(id)
  if (!row || row.status === 'archived' || row.status === 'deleted') throw new Error('This terminal is no longer available.')
}

export function restartSession(services: HandlerServices, sessionId: string): Promise<any> {
  return runTerminalAction(services, sessionId, restartSessionProcess)
}

async function restartSessionProcess(
  { db, pty }: HandlerServices,
  sessionId: string
): Promise<any> {
  const session = db.getSession(sessionId)
  if (!session) throw new Error('Session not found')

  // Kill existing process if running
  await pty.killSessionAndWait(sessionId)

  // Check if worktree directory still exists
  const cwd = resolveSessionWorkingDirectory(db, session, { allowProjectFallback: true })
  if (!cwd) {
    throw new Error('The session working directory is no longer available.')
  }

  const updates: Parameters<DatabaseService['updateSession']>[1] = {}
  if (session.type === 'quick-terminal') {
    assertLaunchTarget(db, pty, 'session', sessionId)
    // Quick terminal: spawn plain shell
    await pty.spawn(sessionId, cwd)
  } else {
    const provider = (session.provider as string) || 'claude'
    const resolvedModel = await resolveLaunchModel(db, provider, session.model as string)
    assertLaunchTarget(db, pty, 'session', sessionId)
    const runner = getProviderRunner(provider)
    ensureProviderTrust(provider, cwd)

    const args = runner.getArgs({
      bypassPermissions: session.bypass_permissions !== 0,
      model: resolvedModel
    })

    if (runner.sessionBackend) {
      const plan = await runner.sessionBackend.fresh()
      assertLaunchTarget(db, pty, 'session', sessionId)
      args.push(...plan.args)
      Object.assign(updates, {
        provider_session_id: plan.id, provider_session_source: 'allocated',
        provider_session_captured_at: null, provider_session_validated_at: null,
        resume_status: 'ready', resume_reason: null
      })
    } else if (provider === 'claude') {
      const newClaudeSessionId = uuidv4()
      updates.claude_session_id = newClaudeSessionId
      args.push('--session-id', newClaudeSessionId)
    } else if (provider === 'codex') {
      Object.assign(updates, {
        provider_session_id: null,
        provider_session_captured_at: null,
        provider_session_validated_at: null,
        provider_session_source: null,
        resume_status: 'launching',
        resume_reason: 'Waiting for Codex thread capture.'
      })
    } else if (provider === 'gemini') {
      updates.resume_status = 'unsupported'
      updates.resume_reason = 'Gemini CLI sessions are restart-only in Sorcerer right now.'
    } else if (provider === 'opencode') {
      updates.resume_status = 'unsupported'
      updates.resume_reason = 'OpenCode sessions are restart-only in Sorcerer right now.'
    }

    if (resolvedModel !== (session.model as string)) {
      updates.model = resolvedModel
    }
    await pty.spawn(sessionId, cwd, {
      command: runner.resolveBinary(),
      args,
      env: runner.getEnv(sessionId)
    })

    // Re-enable Remote Control if previously set
    if (session.remote_control && provider === 'claude') {
      enableRemoteControl(pty, sessionId)
    }
  }
  const pid = pty.getPid(sessionId)
  await persistTerminalLaunch(pty, sessionId, () => db.updateSession(sessionId, {
    ...updates,
    status: 'active',
    pid: pid ?? null,
    started_at: Math.floor(Date.now() / 1000),
    last_output_tail: null,
    last_exit_code: null,
    last_exited_at: null
  }))

  return db.getSession(sessionId)
}

export function resumeSession(services: HandlerServices, sessionId: string): Promise<any> {
  return runTerminalAction(services, sessionId, resumeSessionProcess)
}

async function resumeSessionProcess(
  { db, pty }: HandlerServices,
  sessionId: string
): Promise<any> {
  const session = db.getSession(sessionId)
  if (!session) throw new Error('Session not found')
  const previousPid = pty.getPid(sessionId)
  const resumeHealth = await getSessionResumeHealth({ db, pty }, sessionId)
  if (pty.getPid(sessionId) !== previousPid) throw new Error('The terminal changed while checking its conversation.')
  if (pty.launchesBlocked) throw new Error('Sorcerer is preparing to restart.')
  if (!resumeHealth.canResume) {
    throw new Error(`${resumeHealth.reason} ${resumeHealth.guidance.join(' ')}`.trim())
  }

  // Kill existing process if running
  await pty.killSessionAndWait(sessionId)

  // Check if worktree directory still exists
  const cwd = resolveSessionWorkingDirectory(db, session, { allowProjectFallback: true })
  if (!cwd) {
    throw new Error('The session working directory is no longer available.')
  }

  let launchModel: string | undefined
  if (session.type === 'quick-terminal') {
    assertLaunchTarget(db, pty, 'session', sessionId)
    // Quick terminal: just restart the shell
    console.log(`[session:resume] ${sessionId}: quick-terminal restart in ${cwd}`)
    await pty.spawn(sessionId, cwd)
  } else {
    const provider = (session.provider as string) || 'claude'
    const resolvedModel = await resolveLaunchModel(db, provider, session.model as string)
    assertLaunchTarget(db, pty, 'session', sessionId)
    const runner = getProviderRunner(provider)
    ensureProviderTrust(provider, cwd)

    let args: string[]

    if (runner.sessionBackend) {
      const plan = runner.sessionBackend.resume(session.provider_session_id, cwd)
      args = [...runner.getArgs({ bypassPermissions: session.bypass_permissions !== 0, model: resolvedModel }), ...plan.args]
      db.updateSession(sessionId, { provider_session_validated_at: Math.floor(Date.now() / 1000), resume_status: 'ready', resume_reason: null })
    } else if (provider === 'claude') {
      const allowCwdRecovery = canRecoverSessionByCwd(db, session)
      let claudeSessionId = session.claude_session_id as string | undefined
      let selectionSource = claudeSessionId ? 'stored' : 'none'
      if (claudeSessionId && !claudeSessionExists(cwd, claudeSessionId)) {
        if (allowCwdRecovery) {
          console.log(`[session:resume] Stored claude_session_id ${claudeSessionId} not found in Claude state, searching for recoverable session...`)
          const actual =
            findMostRecentConversation(cwd) ||
            findMostRecentClaudeRuntimeSession(cwd)
          if (actual) {
            console.log(`[session:resume] Recovered Claude session: ${actual}`)
            claudeSessionId = actual
            selectionSource = 'recovered'
            db.updateSession(sessionId, { claude_session_id: claudeSessionId })
          } else {
            console.log(`[session:resume] No Claude resume target found for cwd: ${cwd}`)
            claudeSessionId = undefined
            selectionSource = 'fresh'
          }
        } else {
          console.log(`[session:resume] Stored claude_session_id ${claudeSessionId} missing; cwd recovery disabled because multiple sessions share ${cwd}`)
          claudeSessionId = undefined
          selectionSource = 'fresh'
        }
      } else if (claudeSessionId && !conversationFileExists(cwd, claudeSessionId)) {
        if (allowCwdRecovery) {
          const transcriptSessionId = findMostRecentConversation(cwd)
          if (transcriptSessionId && transcriptSessionId !== claudeSessionId) {
            console.log(`[session:resume] Replacing runtime-only Claude session ${claudeSessionId} with transcript session ${transcriptSessionId}`)
            claudeSessionId = transcriptSessionId
            selectionSource = 'transcript-upgrade'
            db.updateSession(sessionId, { claude_session_id: claudeSessionId })
          }
        } else {
          console.log(`[session:resume] Keeping runtime-only Claude session ${claudeSessionId}; transcript upgrade disabled because multiple sessions share ${cwd}`)
        }
      }

      args = runner.getArgs({
        bypassPermissions: session.bypass_permissions !== 0,
        model: resolvedModel
      })

      if (claudeSessionId) {
        args.push('--resume', claudeSessionId)
        markSessionResumeState(db, sessionId, 'ready', null)
        console.log(`[session:resume] ${sessionId}: provider=claude mode=resume source=${selectionSource} target=${claudeSessionId} cwd=${cwd}`)
      } else {
        claudeSessionId = uuidv4()
        db.updateSession(sessionId, {
          claude_session_id: claudeSessionId,
          resume_status: 'ready',
          resume_reason: null
        })
        args.push('--session-id', claudeSessionId)
        console.log(`[session:resume] ${sessionId}: provider=claude mode=fresh-session-id target=${claudeSessionId} cwd=${cwd}`)
      }
      trackResume(sessionId)
    } else if (provider === 'codex') {
      const resolvedThread = await resolveCodexThreadForSession({ db, pty }, sessionId)
      assertLaunchTarget(db, pty, 'session', sessionId)
      const providerSessionId = resolvedThread.id || undefined
      const selectionSource = resolvedThread.source
      const ambiguousCwd = !canRecoverSessionByCwd(db, session)

      if (!providerSessionId) {
        if (ambiguousCwd) {
          console.log(`[session:resume] No Codex thread id available for ${sessionId}; blocking resume because multiple sessions share this cwd.`)
          markSessionResumeState(db, sessionId, 'degraded', 'Codex thread identity is missing and this session shares a working directory with other sessions.')
          throw new Error('Codex thread identity is missing for this session and multiple sessions share this directory. Start a new session instead.')
        }

        console.log(`[session:resume] No Codex thread id available for ${sessionId}; blocking resume because no canonical thread was captured.`)
        markSessionResumeState(db, sessionId, 'degraded', 'Codex thread identity is missing for this session.')
        throw new Error('Codex thread identity is missing for this session. Start a new session instead.')
      }

      if (selectionSource && selectionSource !== 'stored' && providerSessionId) {
        console.log(`[session:resume] Recovered Codex thread: ${providerSessionId} via ${selectionSource}`)
        persistCodexSessionIdentity(
          db,
          sessionId,
          providerSessionId,
          selectionSource
        )
      } else if (providerSessionId && isHeuristicCodexThreadSource(session.provider_session_source as string | null | undefined)) {
        persistCodexSessionIdentity(db, sessionId, providerSessionId, 'stored')
      }

      const baseArgs = runner.getArgs({
        bypassPermissions: session.bypass_permissions !== 0,
        model: resolvedModel
      })

      args = ['resume', providerSessionId, ...baseArgs]
      if (providerSessionId) {
        db.updateSession(sessionId, {
          provider_session_validated_at: Math.floor(Date.now() / 1000),
          resume_status: 'ready',
          resume_reason: null
        })
        console.log(`[session:resume] ${sessionId}: provider=codex mode=resume source=${selectionSource || 'none'} target=${providerSessionId} cwd=${cwd}`)
      }
      trackResume(sessionId)
    } else {
      args = runner.getArgs({
        bypassPermissions: session.bypass_permissions !== 0,
        model: resolvedModel,
        hasHistory: true
      })
      console.log(`[session:resume] ${sessionId}: provider=${provider} mode=history cwd=${cwd}`)
    }

    await pty.spawn(sessionId, cwd, {
      command: runner.resolveBinary(),
      args,
      env: runner.getEnv(sessionId)
    })
    launchModel = resolvedModel

    // Re-enable Remote Control if previously set
    if (session.remote_control && provider === 'claude') {
      enableRemoteControl(pty, sessionId)
    }
  }
  const pid = pty.getPid(sessionId)
  await persistTerminalLaunch(pty, sessionId, () => db.updateSession(sessionId, {
    model: launchModel,
    status: 'active',
    pid: pid ?? null,
    started_at: Math.floor(Date.now() / 1000),
    last_output_tail: null,
    last_exit_code: null,
    last_exited_at: null
  }))

  return db.getSession(sessionId)
}

export function setSessionTeam(
  { db }: HandlerServices,
  sessionId: string,
  teamName: string | null
): any {
  db.updateSession(sessionId, { team_name: teamName })
  return db.getSession(sessionId)
}

export async function pushSessionBranch(
  { db, worktree }: HandlerServices,
  sessionId: string
): Promise<{ pushed: boolean; error?: string }> {
  const session = db.getSession(sessionId)
  if (!session) throw new Error('Session not found')
  const project = db.getProject(session.project_id as string)
  if (!project) throw new Error('Project not found')

  const isMainRepo = session.worktree_path === project.path

  // Auto-commit first — skip for main repo sessions
  if (!isMainRepo && session.worktree_path && fs.existsSync(session.worktree_path as string)) {
    const commitResult = await worktree.autoCommit(session.worktree_path as string)
    if (commitResult.committed) {
      console.log('[session:push-branch] Auto-committed:', commitResult.message)
    }
  }

  return worktree.pushBranch(project.path as string, session.branch as string)
}

export async function checkDeleteSafety(
  { db, worktree }: HandlerServices,
  sessionId: string
): Promise<{ dirty: boolean; unmergedCount: number; hasRemote: boolean }> {
  const session = db.getSession(sessionId)
  if (!session) throw new Error('Session not found')

  // Quick terminals have no worktree to protect
  if (session.type === 'quick-terminal') {
    return { dirty: false, unmergedCount: 0, hasRemote: false }
  }

  const project = db.getProject(session.project_id as string)
  if (!project) return { dirty: false, unmergedCount: 0, hasRemote: false }

  let dirty = false
  if (session.worktree_path && fs.existsSync(session.worktree_path as string)) {
    try {
      const git = simpleGit(session.worktree_path as string)
      const status = await git.status()
      dirty = !status.isClean()
    } catch { /* ignore */ }
  }

  const { count: unmergedCount } = await worktree.hasUnmergedCommits(project.path as string, session.branch as string)

  let hasRemote = false
  try {
    const git = simpleGit(project.path as string)
    const remotes = await git.getRemotes(true)
    hasRemote = remotes.some((r) => r.name === 'origin')
  } catch { /* ignore */ }

  return { dirty, unmergedCount, hasRemote }
}

export async function getSessionGitStatus(
  { db, worktree }: HandlerServices,
  sessionId: string
): Promise<any> {
  const session = db.getSession(sessionId)
  if (!session) return null
  if (!session.worktree_path || !fs.existsSync(session.worktree_path as string)) return null
  return worktree.getSessionGitStatus(session.worktree_path as string)
}

export async function landOnMain(
  { db, pty, worktree }: HandlerServices,
  sessionId: string
): Promise<{ landed: boolean; error?: string; warning?: string }> {
  const session = db.getSession(sessionId)
  if (!session) throw new Error('Session not found')
  const project = db.getProject(session.project_id as string)
  if (!project) throw new Error('Project not found')

  // Main repo sessions have nothing to land — already on main
  if (session.worktree_path === project.path) {
    return { landed: false, error: 'Cannot land a main repository session — it is already working in the main repo.' }
  }

  if (!session.worktree_path || !fs.existsSync(session.worktree_path as string)) {
    return { landed: false, error: 'The session worktree is missing. Restore it before landing.' }
  }
  if (workspaceContainsRuntime(session.worktree_path as string)) {
    return { landed: false, error: 'Sorcerer is running from this workspace. Start Sorcerer from another location before landing this session.' }
  }
  const preflight = await worktree.checkLandPrerequisites(project.path as string)
  if (preflight.error) return { landed: false, error: preflight.error }

  // Stop the process before capturing files; leave the workspace and session intact.
  if (pty.isRunning(sessionId)) {
    try { await pty.killSessionAndWait(sessionId) } catch (err: any) {
      return { landed: false, error: `Could not stop the session: ${err?.message || 'unknown error'}` }
    }
  }
  db.updateSession(sessionId, { status: 'idle', pid: null })

  // Auto-commit dirty work in the worktree
  if (session.worktree_path && fs.existsSync(session.worktree_path as string)) {
    const commitResult = await worktree.autoCommit(session.worktree_path as string)
    if (commitResult.committed) {
      console.log('[session:land-on-main] Auto-committed:', commitResult.message)
    }
    if (!(await simpleGit(session.worktree_path as string).status()).isClean()) {
      return { landed: false, error: 'Could not commit all session changes. The session and worktree were kept; check Git status and commit them before retrying.' }
    }
  }

  // Rebase onto latest main before attempting the squash merge
  if (session.worktree_path && fs.existsSync(session.worktree_path as string)) {
    const rebaseResult = await worktree.rebaseOntoMain(
      project.path as string,
      session.worktree_path as string,
      session.branch as string
    )
    if (rebaseResult.rebased) {
      console.log('[session:land-on-main] Rebased onto main before merge')
    } else if (rebaseResult.error) {
      return { landed: false, error: rebaseResult.error }
    }
  }

  // Squash merge to main
  const mergeResult = await worktree.squashMergeToMain(
    project.path as string,
    session.branch as string,
    session.name as string
  )

  if (!mergeResult.merged) {
    // Merge failed — restore session to idle state so it's not left broken
    db.updateSession(sessionId, { status: 'idle', pid: null })
    return { landed: false, error: mergeResult.error }
  }

  // Keep the session and workspace, including ignored files and possibly the
  // running app itself. Cleanup can be performed explicitly after inspection.
  return { landed: true, warning: mergeResult.warning }
}

export function restoreSession(
  { db, pty }: HandlerServices,
  sessionId: string
): any {
  if (pendingTerminalActions.get(pty)?.has(sessionId) || db.getSession(sessionId)?.status !== 'archived') {
    throw new Error('Only archived sessions can be restored.')
  }
  db.updateSession(sessionId, { status: 'idle', archived_at: null })
  return db.getSession(sessionId)
}

// ── Agent handlers ──────────────────────────────────────────

export function listAgents({ db }: HandlerServices): any[] {
  return getFeatureFlags(db).standaloneAgents ? db.listAgents() : []
}

function writeAgentManifest(
  agentId: string,
  data: { name: string; description?: string; system_prompt?: string; mcp_config?: string; mission?: string; created_at?: number; provider?: string; model?: string }
): void {
  const dir = path.join(os.homedir(), '.sorcerer', 'agents', agentId)
  fs.mkdirSync(dir, { recursive: true })
  const manifest = {
    name: data.name,
    description: data.description || '',
    system_prompt: data.system_prompt || '',
    mcp_config: data.mcp_config || '',
    mission: data.mission || '',
    created_at: data.created_at || Math.floor(Date.now() / 1000),
    provider: data.provider || '',
    model: data.model || ''
  }
  fs.writeFileSync(path.join(dir, 'agent.json'), JSON.stringify(manifest, null, 2), 'utf8')
}

export async function addAgent(
  { db }: HandlerServices,
  data: {
    id?: string; name: string; description?: string; system_prompt?: string; mcp_config?: string;
    bypass_permissions?: boolean; remote_control?: boolean;
    mission?: string; auto_start?: boolean; auto_restart?: boolean; restart_delay?: number; max_restarts?: number; schedule_minutes?: number;
    provider?: string; model?: string
  }
): Promise<any> {
  requireStandaloneAgents(db)
  const id = data.id || uuidv4()
  const resolvedProvider = data.provider || await getDefaultProviderId(db)
  const resolvedModel = await resolveLaunchModel(db, resolvedProvider, data.model)
  // Create scratch directory for this agent
  const cwd = path.join(os.homedir(), '.sorcerer', 'agents', id)
  fs.mkdirSync(cwd, { recursive: true })
  ensureProviderTrust(resolvedProvider, cwd)
  const agent = db.addAgent({
    id, ...data,
    bypass_permissions: (data.bypass_permissions !== false) ? 1 : 0,
    remote_control: data.remote_control ? 1 : 0,
    mission: data.mission || '',
    auto_start: data.auto_start ? 1 : 0,
    auto_restart: data.auto_restart ? 1 : 0,
    restart_delay: data.restart_delay ?? 30,
    max_restarts: data.max_restarts ?? 10,
    schedule_minutes: data.schedule_minutes ?? 0,
    provider: resolvedProvider,
    model: resolvedModel
  })
  writeAgentManifest(id, { ...data, provider: resolvedProvider, model: resolvedModel })
  return agent
}

export function updateAgent(
  { db }: HandlerServices,
  id: string,
  updates: any
): any {
  requireStandaloneAgents(db)
  const agent = db.updateAgent(id, updates)
  // Keep manifest in sync when metadata changes
  if (agent && (updates.name || updates.description || updates.system_prompt || updates.mcp_config || updates.mission !== undefined || updates.provider || updates.model)) {
    writeAgentManifest(id, {
      name: agent.name as string,
      description: agent.description as string,
      system_prompt: agent.system_prompt as string,
      mcp_config: agent.mcp_config as string,
      mission: agent.mission as string,
      created_at: agent.created_at as number,
      provider: agent.provider as string,
      model: agent.model as string
    })
  }
  return agent
}

export function removeAgent(
  { db, pty }: HandlerServices,
  id: string
): void {
  requireStandaloneAgents(db)
  if (pty.isRunning(id)) {
    pty.kill(id)
  }
  db.removeAgent(id)
  // Remove manifest immediately (not locked) so orphan scanner won't offer re-import
  const agentDir = path.join(os.homedir(), '.sorcerer', 'agents', id)
  const manifestPath = path.join(agentDir, 'agent.json')
  try { fs.unlinkSync(manifestPath) } catch { /* already gone */ }
  // Attempt full directory cleanup after PTY file handles are released
  setTimeout(() => {
    try {
      fs.rmSync(agentDir, { recursive: true, force: true })
    } catch { /* will be cleaned up on next restart or manually */ }
  }, 3000)
}

export function startAgent(services: HandlerServices, agentId: string): Promise<any> {
  return runTerminalAction(services, agentId, startAgentProcess)
}

async function startAgentProcess(
  { db, pty }: HandlerServices,
  agentId: string
): Promise<any> {
  requireStandaloneAgents(db)
  const agent = db.getAgent(agentId)
  if (!agent) throw new Error('Agent not found')

  await pty.killSessionAndWait(agentId)

  const cwd = path.join(os.homedir(), '.sorcerer', 'agents', agentId)
  fs.mkdirSync(cwd, { recursive: true })
  
  const provider = (agent.provider as string) || 'claude'
  const resolvedModel = await resolveLaunchModel(db, provider, agent.model as string)
  assertLaunchTarget(db, pty, 'agent', agentId)
  const runner = getProviderRunner(provider)
  ensureProviderTrust(provider, cwd)

  const args = runner.getArgs({
    mission: agent.mission as string,
    systemPrompt: agent.system_prompt as string,
    mcpConfig: agent.mcp_config as string,
    bypassPermissions: agent.bypass_permissions !== 0,
    model: resolvedModel
  })

  let providerSessionId: string | undefined
  if (runner.sessionBackend) {
    const plan = await runner.sessionBackend.fresh()
    assertLaunchTarget(db, pty, 'agent', agentId)
    args.push(...plan.args)
    providerSessionId = plan.id
  }

  if (provider === 'claude') {
    const claudeSessionId = uuidv4()
    args.push('--session-id', claudeSessionId)
  }

  await pty.spawn(agentId, cwd, {
    command: runner.resolveBinary(),
    args,
    env: runner.getEnv(agentId)
  })
  const pid = pty.getPid(agentId)
  await persistTerminalLaunch(pty, agentId, () => db.updateAgent(agentId, { status: 'active', pid: pid ?? null, model: resolvedModel, provider_session_id: providerSessionId }))

  // Enable Remote Control if configured (only for interactive agents, and if supported)
  if (agent.remote_control && !agent.mission && provider === 'claude') {
    enableRemoteControl(pty, agentId)
  }

  return db.getAgent(agentId)
}

export function resumeAgent(services: HandlerServices, agentId: string): Promise<any> {
  return runTerminalAction(services, agentId, resumeAgentProcess)
}

async function resumeAgentProcess(
  { db, pty }: HandlerServices,
  agentId: string
): Promise<any> {
  requireStandaloneAgents(db)
  const agent = db.getAgent(agentId)
  if (!agent) throw new Error('Agent not found')

  const backend = getProviderRunner(agent.provider || 'claude').sessionBackend
  const sessionPlan = backend?.resume(agent.provider_session_id, path.join(os.homedir(), '.sorcerer', 'agents', agentId))

  await pty.killSessionAndWait(agentId)

  const cwd = path.join(os.homedir(), '.sorcerer', 'agents', agentId)
  fs.mkdirSync(cwd, { recursive: true })
  
  const provider = (agent.provider as string) || 'claude'
  const resolvedModel = await resolveLaunchModel(db, provider, agent.model as string)
  assertLaunchTarget(db, pty, 'agent', agentId)
  const runner = getProviderRunner(provider)
  ensureProviderTrust(provider, cwd)

  const args = runner.getArgs({
    mission: agent.mission as string,
    systemPrompt: agent.system_prompt as string,
    mcpConfig: agent.mcp_config as string,
    bypassPermissions: agent.bypass_permissions !== 0,
    model: resolvedModel,
    hasHistory: true
  })

  if (sessionPlan) args.push(...sessionPlan.args)

  if (provider === 'claude') {
    trackResume(agentId)
  }

  await pty.spawn(agentId, cwd, {
    command: runner.resolveBinary(),
    args,
    env: runner.getEnv(agentId)
  })
  const pid = pty.getPid(agentId)
  await persistTerminalLaunch(pty, agentId, () => db.updateAgent(agentId, { status: 'active', pid: pid ?? null, model: resolvedModel }))

  // Re-enable Remote Control if configured
  if (agent.remote_control && provider === 'claude') {
    enableRemoteControl(pty, agentId)
  }

  return db.getAgent(agentId)
}

export function restartAgent(services: HandlerServices, agentId: string): Promise<any> {
  return runTerminalAction(services, agentId, restartAgentProcess)
}

async function restartAgentProcess(
  { db, pty }: HandlerServices,
  agentId: string
): Promise<any> {
  requireStandaloneAgents(db)
  const agent = db.getAgent(agentId)
  if (!agent) throw new Error('Agent not found')

  await pty.killSessionAndWait(agentId)

  const cwd = path.join(os.homedir(), '.sorcerer', 'agents', agentId)
  fs.mkdirSync(cwd, { recursive: true })
  
  const provider = (agent.provider as string) || 'claude'
  const resolvedModel = await resolveLaunchModel(db, provider, agent.model as string)
  assertLaunchTarget(db, pty, 'agent', agentId)
  const runner = getProviderRunner(provider)
  ensureProviderTrust(provider, cwd)

  const args = runner.getArgs({
    mission: agent.mission as string,
    systemPrompt: agent.system_prompt as string,
    mcpConfig: agent.mcp_config as string,
    bypassPermissions: agent.bypass_permissions !== 0,
    model: resolvedModel,
    hasHistory: false
  })

  let providerSessionId: string | undefined
  if (runner.sessionBackend) {
    const plan = await runner.sessionBackend.fresh()
    assertLaunchTarget(db, pty, 'agent', agentId)
    args.push(...plan.args)
    providerSessionId = plan.id
  }

  if (provider === 'claude') {
    const claudeSessionId = uuidv4()
    args.push('--session-id', claudeSessionId)
  }

  await pty.spawn(agentId, cwd, {
    command: runner.resolveBinary(),
    args,
    env: runner.getEnv(agentId)
  })
  const pid = pty.getPid(agentId)
  await persistTerminalLaunch(pty, agentId, () => db.updateAgent(agentId, { status: 'active', pid: pid ?? null, model: resolvedModel, provider_session_id: providerSessionId }))

  // Re-enable Remote Control if configured
  if (agent.remote_control && provider === 'claude') {
    enableRemoteControl(pty, agentId)
  }

  return db.getAgent(agentId)
}

export async function createAgentQuickTerminal(
  { db, pty }: HandlerServices,
  agentId: string
): Promise<{ id: string; name: string; status: string; type: string; agentId: string; pid: number | null }> {
  requireStandaloneAgents(db)
  const agent = db.getAgent(agentId)
  if (!agent) throw new Error('Agent not found')

  const cwd = path.join(os.homedir(), '.sorcerer', 'agents', agentId)
  fs.mkdirSync(cwd, { recursive: true })

  const id = uuidv4()
  const name = `Terminal (${(agent.name as string)})`

  await pty.spawn(id, cwd)
  const pid = pty.getPid(id)

  return { id, name, status: 'active', type: 'quick-terminal', agentId, pid: pid ?? null }
}

export function killAgent(
  { db, pty }: HandlerServices,
  agentId: string
): void {
  requireStandaloneAgents(db)
  if (pty.isRunning(agentId)) {
    pty.kill(agentId)
  }
  db.updateAgent(agentId, { status: 'idle', pid: null })
}

// ── Terminal I/O handlers ───────────────────────────────────

export function terminalWrite(
  { pty }: HandlerServices,
  sessionId: string,
  data: string
): void {
  pty.write(sessionId, data)
}

export function terminalResize(
  { pty }: HandlerServices,
  sessionId: string,
  cols: number,
  rows: number
): void {
  pty.resize(sessionId, cols, rows)
}

// ── Team/agent monitoring handlers ──────────────────────────

export function listTeams({ fileWatcher }: HandlerServices): any[] {
  return fileWatcher.listTeams()
}

export function getTeamTasks(
  { db, fileWatcher }: HandlerServices,
  teamName: string
): any[] {
  // Gather tasks from team-name directory
  const teamTasks = fileWatcher.getTeamTasks(teamName)
  // Also gather tasks from session-ID and agent-ID directories linked to this team
  const sessions = db.listSessions()
  const linkedSessions = sessions.filter((s: any) => s.team_name === teamName)
  const agents = db.listAgents()
  const linkedAgents = agents.filter((a: any) => a.team_name === teamName)
  const sessionTasks = [...linkedSessions, ...linkedAgents].flatMap((item: any) =>
    fileWatcher.getTeamTasks(item.id)
  )
  // Merge, deduplicate by id, and filter out internal team-spawn tasks
  const seen = new Set<string>()
  const merged: any[] = []
  for (const t of [...teamTasks, ...sessionTasks]) {
    if (seen.has(t.id)) continue
    seen.add(t.id)
    if (t.metadata?._internal) continue
    merged.push(t)
  }
  return merged
}

export function getTeamInbox(
  { fileWatcher }: HandlerServices,
  teamName: string,
  agentName: string
): any[] {
  return fileWatcher.getTeamInbox(teamName, agentName)
}

// ── Settings handlers ───────────────────────────────────────

export function getSetting(
  { db }: HandlerServices,
  key: string
): string | undefined {
  return db.getSetting(key)
}

export function setSetting(
  { db, pty }: HandlerServices,
  key: string,
  value: string
): void {
  db.setSetting(key, value)
  // Apply shell setting immediately
  if (key === 'shell') {
    pty.setCustomShell(value || undefined)
  }
}

export function listProviders(
  { db }: HandlerServices
): Promise<any[]> {
  return listProviderRegistry(db, true)
}

export function refreshProviders(
  { db }: HandlerServices
): Promise<any[]> {
  return refreshProviderRegistry(db)
}

// ── Quick Notes handlers ─────────────────────────────────────

export function loadQuickNote(
  { db }: HandlerServices,
  parentId: string,
  parentType: string
): any | undefined {
  if (parentType === 'agent' && !getFeatureFlags(db).standaloneAgents) return undefined
  return db.getQuickNote(parentId, parentType)
}

export function saveQuickNote(
  { db }: HandlerServices,
  id: string,
  parentId: string,
  parentType: string,
  content: string
): void {
  if (parentType === 'agent') requireStandaloneAgents(db)
  db.saveQuickNote(id, parentId, parentType, content)
}

export function deleteQuickNote(
  { db }: HandlerServices,
  parentId: string,
  parentType: string
): void {
  if (parentType === 'agent') requireStandaloneAgents(db)
  db.deleteQuickNote(parentId, parentType)
}

export function listQuickNoteParents(
  { db }: HandlerServices
): { parent_id: string; parent_type: string }[] {
  return db.listQuickNoteParents().filter((note) => note.parent_type !== 'agent' || getFeatureFlags(db).standaloneAgents)
}

// ── Remote Control handlers ─────────────────────────────────

export function setSessionRemoteControl(
  { db, pty }: HandlerServices,
  sessionId: string,
  enabled: boolean
): any {
  db.updateSession(sessionId, { remote_control: enabled ? 1 : 0 })

  // If enabling on a running session, send the command now
  if (enabled && pty.isRunning(sessionId)) {
    pty.write(sessionId, '/remote-control\n')
  }

  return db.getSession(sessionId)
}

export function setAgentRemoteControl(
  { db, pty }: HandlerServices,
  agentId: string,
  enabled: boolean
): any {
  requireStandaloneAgents(db)
  db.updateAgent(agentId, { remote_control: enabled ? 1 : 0 })

  // If enabling on a running agent, send the command now
  if (enabled && pty.isRunning(agentId)) {
    pty.write(agentId, '/remote-control\n')
  }

  return db.getAgent(agentId)
}

// ── System info handlers ────────────────────────────────────

export function getUserInfo(): { username: string; homedir: string } {
  const info = os.userInfo()
  return {
    username: info.username,
    homedir: info.homedir
  }
}

export function getNetworkIp(): string {
  const interfaces = os.networkInterfaces()
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family !== 'IPv4' || iface.internal) continue
      // Never silently advertise a public interface in an HTTP pairing link.
      // VPNs using RFC1918 or carrier-grade-NAT space remain discoverable.
      if (isSafeAutomaticallyAdvertisedIpv4(iface.address)) return iface.address
    }
  }
  return '127.0.0.1'
}
