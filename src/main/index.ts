import { getFeatureFlags, requireStandaloneAgents } from './services/features'
import type { FeatureFlags } from '../shared/features'
import { sameLocalPath } from '../shared/worktree-branch'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { CodexLiveIdentityCapture } from './services/codex-live-identity'
import { PTYService } from './services/pty-service'
import { DatabaseService } from './services/database-service'
import { getSorcererDataDir, hasCustomSorcererDataDir } from './services/data-dir'
import { WorktreeService } from './services/worktree-service'
import { FileWatcherService } from './services/file-watcher-service'
import { PopoutService } from './services/popout-service'
import { findProviderRunner } from './services/provider-runners'
import { persistSessionExit } from './services/session-exit'
import { isStrictChildPath } from './services/path-safety'
import { registerIPC, getGlobalApiServer } from './ipc/handlers'
import { UpdateService } from './services/update-service'
import { flushUpdateDrafts } from './services/update-restart'
import { waitForUpdateTasks } from './services/wait-for-update-tasks'
import { syncWorktrees, checkResumeFailed, canRecoverSessionByCwd, clearProviderLaunchExclusions, collectProviderExcludeIds, persistCodexSessionIdentity, markSessionResumeState, reconcileCodexSessions, reconcileProviderSessions, resolveSessionWorkingDirectory, resolveCodexExitThreadIdentity, codexThreadBelongsToCwd } from './ipc/shared-handlers'
import { AgentOrchestrator } from './services/agent-orchestrator'
import { cancelProviderRefresh, refreshProviders as refreshProviderRegistry } from './services/provider-registry'
import { isExternalWebUrl, secureWindowContents } from './window-security'

// Install before any BrowserWindow is created so popouts share the same boundary.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() === 'window') {
    secureWindowContents(contents, (url) => shell.openExternal(url))
  }
})

// On macOS/Linux, Electron doesn't inherit the user's shell PATH.
// Fix process.env.PATH so spawned processes (e.g. 'claude') can be found.
async function restoreShellPath(): Promise<void> {
  if (process.platform === 'win32') return
  try {
    const userShell = process.env.SHELL || '/bin/bash'
    const { stdout: shellPath } = await promisify(execFile)(userShell, ['-ilc', 'echo -n $PATH'], {
      encoding: 'utf8',
      timeout: 5000
    })
    if (shellPath) process.env.PATH = shellPath
  } catch { /* keep existing PATH */ }
}

// All instances sharing a data directory share its sorcerer.db. Acquire
// Electron's process lock against that data root before opening it, regardless
// of the UI profile. An older Sorcerer version cannot participate in this lock;
// users must close it before starting the updated app.
const dataDir = getSorcererDataDir()
const uiDataPath = app.getPath('userData')
const instanceLockPath = path.join(dataDir, 'instance-lock')
fs.mkdirSync(instanceLockPath, { recursive: true })
app.setPath('userData', instanceLockPath)
const ownsDatabaseLock = app.requestSingleInstanceLock()
app.setPath('userData', uiDataPath)
if (!ownsDatabaseLock) {
  console.error('[startup] Another Sorcerer instance is using the shared database. Close it before starting another instance.')
  app.quit()
}

// ── Dev mode / custom data dir isolation ─────────────────────
// When SORCERER_DATA_DIR is set, isolate Electron userData (localStorage,
// caches, window state) inside that directory as well. Otherwise keep the
// existing profile layout (separate -dev profile for unpackaged builds).
if (hasCustomSorcererDataDir()) {
  app.setPath('userData', path.join(dataDir, 'electron-data'))
} else if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('userData'), '-dev'))
}

// ── Memory optimizations ─────────────────────────────────────
// Disable GPU entirely — Sorcerer is a terminal app, no WebGL/3D needed.
// This eliminates the GPU process, its memory overhead, and disk cache lock
// errors on Windows when restarting quickly or running multiple instances.
app.disableHardwareAcceleration()
// Limit renderer JS heap to 128 MB (default is ~4 GB on 64-bit)
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=128')
// Disable background tab throttling workarounds that bloat memory
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')

let mainWindow: BrowserWindow | null = null
let ptyService: PTYService
let dbService: DatabaseService
let worktreeService: WorktreeService
let fileWatcherService: FileWatcherService
let popoutService: PopoutService
let agentOrchestrator: AgentOrchestrator | null = null
let processFeatureFlags: Readonly<FeatureFlags> | undefined
let saveWindowBoundsTimer: NodeJS.Timeout | null = null
let rateLimitsWatcher: fs.FSWatcher | null = null
let rateLimitsDebounceTimer: ReturnType<typeof setTimeout> | null = null
const pendingExitPersistence = new Set<Promise<void>>()
const pendingStartupTasks = new Set<Promise<void>>()
let isShuttingDown = false
let updateService: UpdateService | null = null
let preparingUpdate = false
let resumeRemoteAfterUpdateFailure = false
let updatePersistenceError: unknown

async function prepareUpdateInstall(): Promise<void> {
  preparingUpdate = true
  updatePersistenceError = undefined
  agentOrchestrator?.stop()
  ptyService.setSpawnsBlocked(true)
  await flushUpdateDrafts(BrowserWindow.getAllWindows())
  isShuttingDown = true
  cancelProviderRefresh(dbService)
  const server = getGlobalApiServer()
  resumeRemoteAfterUpdateFailure = server?.isRunning() ?? false
  server?.stop()
  await waitForUpdateTasks(pendingStartupTasks)
  getGlobalApiServer()?.stop()
  await ptyService.killAllAndWaitStrict()
  await waitForUpdateTasks(pendingExitPersistence)
  if (updatePersistenceError) throw new Error('Session state could not be saved. Please retry before installing the update.')
  flushWindowBounds()
  // Keep the database usable if the installer cannot launch.
  dbService.flush()
}

function resumeAfterUpdateFailure(): void {
  preparingUpdate = false
  isShuttingDown = false
  ptyService.setSpawnsBlocked(false)
  if (dbService && getFeatureFlags(dbService).standaloneAgents) agentOrchestrator?.start()
  if (resumeRemoteAfterUpdateFailure) {
    void getGlobalApiServer()?.start().catch((error) => console.error('[updates] Could not resume remote access:', error))
  }
  resumeRemoteAfterUpdateFailure = false
}

function requireEnabledPanel(panelId: string): void {
  if (dbService && (panelId.startsWith('quicknotes:agent:') || dbService.getAgent(panelId))) {
    requireStandaloneAgents(dbService)
  }
}

function collectPopoutEntities(panelIds: string[]): { sessions: any[]; agents: any[]; projects: any[] } {
  const sessions = new Map<string, any>()
  const agents = new Map<string, any>()
  const projects = new Map<string, any>()

  const addSession = (sessionId: string) => {
    const session = dbService?.getSession(sessionId)
    if (!session) return false
    sessions.set(session.id as string, session)
    const projectId = session.project_id as string | undefined
    if (projectId) {
      const project = dbService?.getProject(projectId)
      if (project) {
        projects.set(project.id as string, project)
      }
    }
    return true
  }

  const addAgent = (agentId: string) => {
    if (!dbService || !getFeatureFlags(dbService).standaloneAgents) return false
    const agent = dbService.getAgent(agentId)
    if (!agent) return false
    agents.set(agent.id as string, agent)
    return true
  }

  for (const panelId of panelIds) {
    if (!panelId) continue
    const quickNotesMatch = panelId.match(/^quicknotes:(session|agent):(.+)$/)
    if (quickNotesMatch) {
      const [, parentType, parentId] = quickNotesMatch
      if (parentType === 'session') {
        addSession(parentId)
      } else {
        addAgent(parentId)
      }
      continue
    }

    if (addSession(panelId)) continue
    addAgent(panelId)
  }

  return {
    sessions: Array.from(sessions.values()),
    agents: Array.from(agents.values()),
    projects: Array.from(projects.values())
  }
}

function getWindowBounds(): { x?: number; y?: number; width: number; height: number; maximized: boolean } {
  const defaults = { width: 1200, height: 800, maximized: false }
  if (!dbService) return defaults
  try {
    const saved = dbService.getSetting('windowBounds')
    if (saved) return JSON.parse(saved)
  } catch { /* use defaults */ }
  return defaults
}

function saveWindowBounds(): void {
  if (!mainWindow || !dbService || mainWindow.isDestroyed()) return
  try {
    const maximized = mainWindow.isMaximized()
    // Only save non-maximized bounds so we restore to a good size
    if (!maximized) {
      const bounds = mainWindow.getBounds()
      dbService.setSetting('windowBounds', JSON.stringify({ ...bounds, maximized: false }))
    } else {
      // Preserve previous x/y/width/height but mark as maximized
      let parsed: { width: number; height: number; [key: string]: unknown } = { width: 1200, height: 800 }
      try {
        const prev = dbService.getSetting('windowBounds')
        if (prev) parsed = JSON.parse(prev)
      } catch {
        parsed = { width: 1200, height: 800 }
      }
      dbService.setSetting('windowBounds', JSON.stringify({ ...parsed, maximized: true }))
    }
  } catch (err) {
    console.warn('[window] Failed to save window bounds:', err)
  }
}

function scheduleSaveWindowBounds(): void {
  if (saveWindowBoundsTimer) {
    clearTimeout(saveWindowBoundsTimer)
  }
  saveWindowBoundsTimer = setTimeout(() => {
    saveWindowBoundsTimer = null
    saveWindowBounds()
  }, 150)
}

function flushWindowBounds(): void {
  if (saveWindowBoundsTimer) {
    clearTimeout(saveWindowBoundsTimer)
    saveWindowBoundsTimer = null
  }
  saveWindowBounds()
}

function trackExitPersistence(task: Promise<void>): void {
  pendingExitPersistence.add(task)
  void task.finally(() => {
    pendingExitPersistence.delete(task)
  })
}

async function waitForExitPersistence(timeoutMs = 2000): Promise<void> {
  if (pendingExitPersistence.size === 0) return

  await Promise.race([
    Promise.allSettled(Array.from(pendingExitPersistence)).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
  ])
}

function trackStartupTask(task: Promise<void>): void {
  pendingStartupTasks.add(task)
  void task.finally(() => {
    pendingStartupTasks.delete(task)
  })
}

async function waitForStartupTasks(timeoutMs = 3000): Promise<void> {
  if (pendingStartupTasks.size === 0) return

  await Promise.race([
    Promise.allSettled(Array.from(pendingStartupTasks)).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
  ])
}

async function createWindow(): Promise<void> {
  // Initialize database first so we can read window bounds
  dbService = new DatabaseService({ recoverOnStartup: true })
  await dbService.ensureReady()
  processFeatureFlags = getFeatureFlags(dbService, processFeatureFlags)

  const bounds = getWindowBounds()

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 12, y: 10 } }
      : {
          titleBarOverlay: {
            color: '#0f0e0c',
            symbolColor: '#a69e8e',
            height: 36
          }
        }),
    backgroundColor: '#0f0e0c',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
      v8CacheOptions: 'bypassHeatCheck'
    }
  })

  if (bounds.maximized) {
    mainWindow.maximize()
  }

  // Initialize remaining services
  try {
    ptyService = new PTYService(mainWindow)
    worktreeService = new WorktreeService()
    popoutService = new PopoutService(mainWindow)
    fileWatcherService = new FileWatcherService(mainWindow, dbService)

  } catch (err) {
    console.error('[startup] Service initialization failed:', err)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.destroy()
      mainWindow = null
    }
    throw err
  }

  // Register IPC handlers
  if (!updateService) {
    updateService = new UpdateService({
      getSetting: (key) => dbService.getSetting(key),
      broadcast: (state) => {
        if (preparingUpdate && state.status !== 'installing') resumeAfterUpdateFailure()
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('system:updates:state', state)
        }
      }
    })
    updateService.setBeforeInstall(prepareUpdateInstall)
    updateService.start()
  }
  registerIPC(ptyService, dbService, worktreeService, fileWatcherService, updateService)

  // Start the agent orchestrator — handles scheduled runs, output capture, decisions
  if (getFeatureFlags(dbService).standaloneAgents && !agentOrchestrator) {
    agentOrchestrator = new AgentOrchestrator(dbService, ptyService, mainWindow)
    agentOrchestrator.start()
  }

  // Capture Codex thread IDs from live PTY output as soon as Codex prints them.
  const liveIdentities = new Map<string, CodexLiveIdentityCapture | null>()
  ptyService.onOutput((sessionId, data) => {
    if (!liveIdentities.has(sessionId)) {
      const session = dbService.getSession(sessionId)
      const capture = session?.provider === 'codex' && session.type !== 'quick-terminal'
        ? new CodexLiveIdentityCapture(
            async id => {
              const cwd = resolveSessionWorkingDirectory(dbService, session, { allowProjectFallback: true })
              return !!cwd && codexThreadBelongsToCwd(id, cwd)
            },
            id => {
              const current = dbService.getSession(sessionId)
              if (!current || (current.provider_session_id === id && current.resume_status === 'ready' &&
                  current.provider_session_source === 'live-output')) return
              persistCodexSessionIdentity(dbService, sessionId, id, 'live-output')
            },
            error => console.error(`[codex-thread] ${sessionId}: failed to persist live-output identity`, error)
          )
        : null
      liveIdentities.set(sessionId, capture)
    }
    liveIdentities.get(sessionId)?.append(data)
  })

  // Detect failed resumes (e.g. "No conversation found to continue")
  ptyService.onExit((sessionId, exitCode, stopRequested, launched) => {
    liveIdentities.get(sessionId)?.stop()
    liveIdentities.delete(sessionId)
    const scrollbackText = ptyService.scrollback.getScrollback(sessionId)
    const reason = checkResumeFailed(sessionId, scrollbackText, stopRequested || !launched)
    let session: any | undefined
    try {
      session = dbService.getSession(sessionId)
      const agent = session ? null : dbService.getAgent(sessionId)

      if (session) {
        const provider = (session.provider as string) || 'claude'
        const saved = persistSessionExit(
          dbService,
          session,
          scrollbackText,
          exitCode,
          launched ? findProviderRunner(provider)?.sessionBackend : undefined,
          () => resolveSessionWorkingDirectory(dbService, session, { allowProjectFallback: true }),
          () => ({
            startedAt: (session.started_at as number | null | undefined) ?? (session.created_at as number | null | undefined) ?? null,
            excludeIds: collectProviderExcludeIds(dbService, provider, sessionId)
          })
        )
        if (saved?.provider_session_id) clearProviderLaunchExclusions(dbService, sessionId)
        if (saved) popoutService.publishSession(saved)
      } else if (agent) {
        const updates: Parameters<DatabaseService['updateAgent']>[1] = { status: 'idle', pid: null }
        if (launched) {
          const provider = (agent.provider as string) || 'claude'
          const backend = findProviderRunner(provider)?.sessionBackend
          if (!agent.provider_session_id && backend?.capture) {
            const agentDir = path.join(getSorcererDataDir(), 'agents', sessionId)
            const capturedId = backend.capture({
              cwd: agentDir,
              startedAt: (agent.last_run_at as number | null | undefined) ?? (agent.created_at as number | null | undefined) ?? null,
              excludeIds: collectProviderExcludeIds(dbService, provider, sessionId)
            })
            if (capturedId) {
              updates.provider_session_id = capturedId
            }
          }
        }
        dbService.updateAgent(sessionId, updates)
        if (updates.provider_session_id) clearProviderLaunchExclusions(dbService, sessionId)
      }
    } catch (err) {
      console.error(`[pty-exit] ${sessionId}: failed to persist exit state`, err)
      if (preparingUpdate) updatePersistenceError = err
      return
    }

    let persistenceTask: Promise<void> | undefined
    if (launched && session && session.provider === 'codex' && session.type !== 'quick-terminal') {
      const cwd = resolveSessionWorkingDirectory(dbService, session, { allowProjectFallback: true })
      const allowCwdRecovery = canRecoverSessionByCwd(dbService, session)
      persistenceTask = (async () => {
        const { providerSessionId, source } = await resolveCodexExitThreadIdentity(session, scrollbackText, {
          cwd,
          allowCwdRecovery
        })
        if (providerSessionId && source) {
          persistCodexSessionIdentity(dbService, sessionId, providerSessionId, source)
          console.log(`[codex-thread] ${sessionId}: stored ${providerSessionId} from ${source}`)
        } else if (!session.provider_session_id) {
          markSessionResumeState(
            dbService,
            sessionId,
            'degraded',
            'Codex thread identity was never captured for this session.'
          )
        }
      })().catch((err) => {
        console.error(`[codex-thread] ${sessionId}: failed to persist exit identity`, err)
        if (preparingUpdate) updatePersistenceError = err
      })
      trackExitPersistence(persistenceTask)
    }

    if (reason) {
      console.log(`[resume-failed] ${sessionId}: ${reason} (exit code ${exitCode})`)
      if (session) {
        console.log(
          `[resume-failed] details provider=${session.provider} claude_session_id=${session.claude_session_id || ''} provider_session_id=${session.provider_session_id || ''} cwd=${session.worktree_path || ''}`
        )
      }
      // Notify renderer
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('session:resume-failed', { sessionId, reason })
        }
      } catch {
        // The window can close while its terminal exit is being persisted.
      }
    }
    return persistenceTask
  })

  // Note: Scheduled agents are managed by the AgentOrchestrator (schedule-based).
  // The old auto-restart handler was removed — orchestrator handles all scheduling.

  // Save window bounds on resize/move
  mainWindow.on('resize', scheduleSaveWindowBounds)
  mainWindow.on('move', scheduleSaveWindowBounds)
  mainWindow.on('maximize', scheduleSaveWindowBounds)
  mainWindow.on('unmaximize', scheduleSaveWindowBounds)

  // Load the renderer
  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('close', flushWindowBounds)

  mainWindow.on('closed', () => {
    flushWindowBounds()
    popoutService.closeAll()
    mainWindow = null
  })

  setImmediate(() => {
    if (isShuttingDown) return
    trackStartupTask(refreshProviderRegistry(dbService).then(() => {
      if (!isShuttingDown && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('providers:updated')
      }
    }).catch(err => {
      if (!isShuttingDown) console.error('[providers] Startup refresh failed (non-fatal):', err)
    }))

    const startupTask = (async () => {
      try {
        const result = await reconcileCodexSessions(dbService)
        if (result.updated > 0) {
          console.log(`[codex-reconcile] checked ${result.checked}, updated ${result.updated}`)
        }
      } catch (err) {
        console.error('[codex-reconcile] Startup reconciliation failed (non-fatal):', err)
      }

      if (isShuttingDown) return

      try {
        const result = await reconcileProviderSessions(dbService)
        if (result.updated > 0) {
          console.log(`[provider-reconcile] checked ${result.checked}, updated ${result.updated}`)
        }
      } catch (err) {
        console.error('[provider-reconcile] Startup reconciliation failed (non-fatal):', err)
      }

      if (isShuttingDown) return

      // Crash recovery: auto-commit orphaned worktrees
      try {
        const allProjects = dbService.listProjects()
        const allSessions = dbService.listSessions()
        for (const project of allProjects) {
          if (isShuttingDown) return
          try {
            const gitDir = path.join(project.path as string, '.git')
            if (!fs.existsSync(gitDir)) continue

            const worktrees = await worktreeService.list(project.path)
            const root = worktreeService.getWorkspacesRoot()

            for (const wt of worktrees) {
              if (isShuttingDown) return
              if (!isStrictChildPath(wt, root) || dbService.isDetachedWorktree(wt)) continue

              const hasSession = allSessions.some(
                (s: any) => sameLocalPath(s.worktree_path, wt) && s.status !== 'deleted'
              )

              if (!hasSession) {
                console.log('[crash-recovery] Orphaned worktree found:', wt)
                const commitResult = await worktreeService.autoCommit(wt)
                if (commitResult.committed) {
                  console.log('[crash-recovery] Auto-committed orphaned work:', commitResult.message)
                }
              }
            }
          } catch (err) {
            console.log('[crash-recovery] Failed to check project:', project.name, err)
          }
        }
      } catch (err) {
        console.error('[crash-recovery] Failed:', err)
      }

      if (isShuttingDown) return

      // Recover orphaned worktree directories that lack DB session records
      try {
        const services = { db: dbService, pty: ptyService, worktree: worktreeService, fileWatcher: fileWatcherService }
        const allProjects = dbService.listProjects()
        for (const project of allProjects) {
          if (isShuttingDown) return
          try {
            const result = await syncWorktrees(services, project.id)
            if (result.created > 0 || result.removed > 0) {
              console.log(`[startup-sync] ${project.name}: recovered ${result.created}, cleaned ${result.removed}`)
            }
          } catch (err) {
            console.log('[startup-sync] Failed for project:', project.name, err)
          }
        }
      } catch (err) {
        console.error('[startup-sync] Failed:', err)
      }

      if (isShuttingDown) return

      // Auto-start agents configured for auto_start (immediate, outside of schedule)
      try {
        const autoStartAgents = (getFeatureFlags(dbService).standaloneAgents ? dbService.listAgents() : []).filter((a: any) => a.auto_start === 1 && a.mission)
        if (autoStartAgents.length > 0) {
          for (const agent of autoStartAgents) {
            if (isShuttingDown) return
            try {
              await agentOrchestrator?.runNow(agent.id)
              console.log(`[startup] Auto-started agent: ${agent.name}`)
            } catch (err) {
              console.error(`[startup] Failed to auto-start agent ${agent.name}:`, err)
            }
          }
        }
      } catch (err) {
        console.error('[startup] Auto-start agent scan failed:', err)
      }

      if (isShuttingDown) return

      // Auto-start remote access if previously enabled
      try {
        const remoteEnabled = dbService.getSetting('remoteEnabled')
        if (remoteEnabled === 'true') {
          const remoteStartupTask = import('./server/api-server').then(async ({ ApiServer }) => {
            const { getOrCreateAuthToken } = await import('./server/auth')
            const port = parseInt(dbService.getSetting('remotePort') || '7437')
            const bindAddress = dbService.getSetting('remoteBindAddress') || '127.0.0.1'
            const authToken = getOrCreateAuthToken(dbService)

            const net = await import('net')
            const portAvailable = await new Promise<boolean>((resolve) => {
              const tester = net.createServer()
              tester.once('error', () => resolve(false))
              tester.listen(port, bindAddress, () => {
                tester.close(() => resolve(true))
              })
            })

            if (!portAvailable) {
              console.log(`[remote-access] Port ${port} already in use, skipping auto-start (another instance may be running)`)
              return
            }

            const { setGlobalApiServer } = await import('./ipc/handlers')
            const server = new ApiServer(
              { db: dbService, pty: ptyService, worktree: worktreeService, fileWatcher: fileWatcherService },
              { port, bindAddress, authToken }
            )
            if (isShuttingDown) return
            await server.start()
            if (isShuttingDown) {
              server.stop()
              return
            }
            setGlobalApiServer(server)
            console.log(`[remote-access] Auto-started on ${bindAddress}:${port}`)
          }).catch((err) => {
            console.error('[remote-access] Auto-start failed:', err)
          })
          trackStartupTask(remoteStartupTask)
        }
      } catch (err) {
        console.error('[remote-access] Startup check failed:', err)
      }

      // ── Statusline: auto-configure + watch rate limits ────────
      const sorcererDir = getSorcererDataDir()
      const statuslineScript = path.join(sorcererDir, 'statusline.cjs')
      try {
        const src = [
          '// Sorcerer statusline script for Claude Code.',
          '// Claude Code pipes JSON on stdin after every response.',
          'const fs = require("fs"), path = require("path");',
          'let input = "";',
          'process.stdin.setEncoding("utf8");',
          'process.stdin.on("data", (c) => { input += c });',
          'process.stdin.on("end", () => {',
          '  try {',
          '    const d = JSON.parse(input), out = {};',
          '    if (d.rate_limits) out.rateLimits = d.rate_limits;',
          '    if (d.cost) out.cost = d.cost;',
          '    out.model = (d.model && (d.model.display_name || d.model.id)) || "";',
          '    out.timestamp = Date.now();',
          `    const dir = ${JSON.stringify(sorcererDir)};`,
          '    fs.mkdirSync(dir, { recursive: true });',
          '    fs.writeFileSync(path.join(dir, "rate-limits.json"), JSON.stringify(out));',
          '  } catch {}',
          '});',
        ].join('\n')
        fs.mkdirSync(sorcererDir, { recursive: true })
        const existing = fs.existsSync(statuslineScript) ? fs.readFileSync(statuslineScript, 'utf8') : ''
        if (src !== existing) fs.writeFileSync(statuslineScript, src)

        if (!hasCustomSorcererDataDir()) {
          const claudeSettingsPath = path.join(os.homedir(), '.claude', 'settings.json')
          if (fs.existsSync(claudeSettingsPath)) {
            const settings = JSON.parse(fs.readFileSync(claudeSettingsPath, 'utf8'))
            const expectedCmd = `node "${statuslineScript.replace(/\\/g, '/')}"`
            if (!settings.statusLine || settings.statusLine.command !== expectedCmd) {
              settings.statusLine = { type: 'command', command: expectedCmd }
              fs.writeFileSync(claudeSettingsPath, JSON.stringify(settings, null, 2))
              console.log('[statusline] Configured Claude Code to use Sorcerer statusline')
            }
          }
        }
      } catch (err) {
        console.log('[statusline] Setup failed (non-fatal):', err)
      }

      const rateLimitsPath = path.join(sorcererDir, 'rate-limits.json')
      try {
        if (!fs.existsSync(rateLimitsPath)) fs.writeFileSync(rateLimitsPath, '{}')
        rateLimitsWatcher?.close()
        rateLimitsWatcher = fs.watch(rateLimitsPath, () => {
          if (rateLimitsDebounceTimer) clearTimeout(rateLimitsDebounceTimer)
          rateLimitsDebounceTimer = setTimeout(() => {
            try {
              const data = JSON.parse(fs.readFileSync(rateLimitsPath, 'utf8'))
              if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('rate-limits:updated', data)
              }
            } catch { /* ignore parse errors */ }
          }, 200)
        })
      } catch (err) {
        console.log('[statusline] Rate limit watcher failed (non-fatal):', err)
      }
    })()
    trackStartupTask(startupTask)
  })
}

if (ownsDatabaseLock) Promise.all([app.whenReady(), restoreShellPath()]).then(() => {
  void createWindow().catch((err) => {
    console.error('[startup] Window creation failed:', err)
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      isShuttingDown = false
      void createWindow().catch((err) => {
        console.error('[startup] Window recreation failed:', err)
      })
    }
  })
})

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('before-quit', () => {
  isShuttingDown = true
  ptyService?.setSpawnsBlocked(true)
  if (dbService) cancelProviderRefresh(dbService)
  updateService?.stop()
})

app.on('window-all-closed', () => {
  void (async () => {
    try {
      isShuttingDown = true
      ptyService?.setSpawnsBlocked(true)
      if (dbService) cancelProviderRefresh(dbService)
      agentOrchestrator?.stop()
      getGlobalApiServer()?.stop()
      flushWindowBounds()
      // Give PTY exit handlers a brief chance to persist final state before the DB closes.
      if (ptyService) await ptyService.killAllAndWait()
      await waitForExitPersistence()
      await waitForStartupTasks()
      agentOrchestrator = null
      if (rateLimitsDebounceTimer) {
        clearTimeout(rateLimitsDebounceTimer)
        rateLimitsDebounceTimer = null
      }
      if (rateLimitsWatcher) {
        rateLimitsWatcher.close()
        rateLimitsWatcher = null
      }
      if (fileWatcherService) fileWatcherService.close()

      if (dbService) {
        try {
          dbService.close()
        } catch (err) {
          console.error('[shutdown] Failed to close database cleanly:', err)
        }
      }
    } catch (err) {
      console.error('[shutdown] Failed during window-all-closed cleanup:', err)
    } finally {
      if (process.platform !== 'darwin') {
        app.quit()
      }
    }
  })()
})

// Handle window control IPC
ipcMain.on('window:minimize', () => mainWindow?.minimize())
ipcMain.on('window:maximize', () => {
  if (mainWindow?.isMaximized()) {
    mainWindow.unmaximize()
  } else {
    mainWindow?.maximize()
  }
})
ipcMain.on('window:close', () => mainWindow?.close())
ipcMain.handle('window:isMaximized', () => mainWindow?.isMaximized() ?? false)
ipcMain.handle('window:openExternal', (_e, url: string) => {
  if (!isExternalWebUrl(url)) throw new Error('Only HTTP and HTTPS links can be opened')
  return shell.openExternal(url)
})
ipcMain.handle('window:openPath', (_e, p: string) => shell.openPath(p))
ipcMain.on('window:setTitleBarOverlay', (_e, options: { color: string; symbolColor: string }) => {
  if (process.platform !== 'darwin') {
    // Update main window
    if (mainWindow) {
      try { mainWindow.setTitleBarOverlay({ ...options, height: 36 }) } catch { /* unsupported */ }
    }
    // Update all pop-out windows
    if (popoutService) {
      for (const win of popoutService.getAllWindows()) {
        try { win.setTitleBarOverlay({ ...options, height: 36 }) } catch { /* ignore */ }
      }
    }
  }
})

// ── Pop-out window IPC ──────────────────────────────────────
ipcMain.handle('popout:open', (_e, panelType: string, panelId: string, entityName: string) => {
  if (preparingUpdate) throw new Error('Sorcerer is preparing to install an update.')
  requireEnabledPanel(panelId)
  const themeId = dbService?.getSetting('theme') || 'default'

  // Look up project name and branch for the popout header
  let projectName: string | undefined
  let branch: string | undefined
  const session = dbService?.getSession(panelId)
  if (session) {
    branch = session.branch as string | undefined
    const project = session.project_id ? dbService?.getProject(session.project_id as string) : null
    if (project) projectName = project.name as string
  }

  const { win, windowId, created } = popoutService.open({ panelType, panelId, entityName, themeId, projectName, branch })

  // Register the pop-out window as a listener for terminal data
  if (created && panelType === 'terminal' && !panelId.startsWith('quicknotes:')) {
    const wc = win.webContents
    ptyService.addListener(panelId, wc)
    win.on('closed', () => {
      ptyService.removeListener(panelId, wc)
    })
  }

  return { opened: true, windowId }
})

ipcMain.handle('popout:close', (_e, panelId: string) => {
  popoutService.close(panelId)
  return { closed: true }
})

ipcMain.handle('popout:isOpen', (_e, panelId: string) => {
  return popoutService.isOpen(panelId)
})

ipcMain.handle('popout:getScrollback', (_e, sessionId: string) => {
  const live = ptyService.scrollback.getScrollback(sessionId)
  if (live) return live

  const session = dbService?.getSession(sessionId)
  return (session?.last_output_tail as string | undefined) || ''
})

ipcMain.handle('popout:getEntities', (_e, panelIds: string[]) => {
  return collectPopoutEntities(panelIds)
})

// A run started in a popout may have no terminal listener in the main window.
// Use the persisted run so a delayed notification cannot undo a newer restart.
ipcMain.on('popout:sessionUpdated', (_e, sessionId: string, status: string, pid: number | null) => {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const session = dbService?.getSession(sessionId)
      mainWindow.webContents.send('popout:sessionUpdated', sessionId,
        session ? session.status : status, session ? session.pid : pid, session)
    }
  } catch { /* main window already destroyed */ }
})

ipcMain.on('popout:broadcastTheme', (_e, themeId: string) => {
  for (const win of popoutService.getAllWindows()) {
    try {
      if (!win.isDestroyed()) {
        win.webContents.send('popout:theme-update', themeId)
      }
    } catch { /* window already destroyed */ }
  }
})

ipcMain.handle('popout:syncPanels', (e, windowId: string, panelIds: string[]) => {
  panelIds.forEach(requireEnabledPanel)
  const diff = popoutService.updatePanels(windowId, panelIds)
  const win = popoutService.getWindowByWebContentsId(e.sender.id)
  if (!win) return diff

  for (const panelId of diff.added) {
    if (!panelId.startsWith('quicknotes:')) {
      ptyService.addListener(panelId, win.webContents)
    }
  }
  for (const panelId of diff.removed) {
    if (!panelId.startsWith('quicknotes:')) {
      ptyService.removeListener(panelId, win.webContents)
    }
  }
  return diff
})

ipcMain.handle('popout:setSelectionTargetReady', (_e, windowId: string, ready: boolean) => {
  popoutService.setSelectionTargetReady(windowId, ready)
  return { ok: true }
})

ipcMain.handle('popout:assignToSelectionTarget', (_e, panelId: string) => {
  requireEnabledPanel(panelId)
  return popoutService.assignToSelectionTarget(panelId)
})
