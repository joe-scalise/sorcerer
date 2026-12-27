import { getFeatureFlags, requireStandaloneAgents } from '../services/features'
import { listInboxItems, createInboxItem, updateInboxItem, reorderInboxItem, deleteInboxItem } from './inbox-handlers'
import { listNotepadNotes, createNotepadNote, updateNotepadNote, deleteNotepadNote } from './notepad-handlers'
import type { WorkspaceCommand } from '../../shared/session'
import type { InboxCreateInput, InboxUpdateInput } from '../../shared/inbox'
import type { NotepadCreateInput, NotepadUpdateInput } from '../../shared/notepad'
import { ipcMain, dialog, shell, app, BrowserWindow } from 'electron'
import { v4 as uuidv4 } from 'uuid'
import os from 'os'
import path from 'path'
import fs from 'fs'
import { simpleGit } from 'simple-git'
import { PTYService } from '../services/pty-service'
import { DatabaseService } from '../services/database-service'
import { getSorcererDataDir } from '../services/data-dir'
import { WorktreeService } from '../services/worktree-service'
import { FileWatcherService } from '../services/file-watcher-service'
import { persistTerminalLaunch } from '../services/terminal-launch'
import { isExternalWebUrl } from '../window-security'
import { resolveDirectChildDir } from '../services/path-safety'
import { UpdateService, isTrustedUpdateSender } from '../services/update-service'
import {
  HandlerServices,
  listProjects,
  addProjectByPath,
  updateProject,
  removeProject,
  syncWorktrees,
  getProjectGitStatus,
  checkProjectGit,
  listSessions,
  createSession,
  spawnShell,
  createQuickTerminal,
  renameSession,
  killSession,
  archiveSession,
  manageWorkspaceSession,
  deleteSession,
  restartSession,
  resumeSession,
  setSessionTeam,
  pushSessionBranch,
  checkDeleteSafety,
  getSessionGitStatus,
  landOnMain,
  restoreSession,
  listAgents,
  addAgent,
  updateAgent as updateAgentHandler,
  removeAgent,
  startAgent,
  resumeAgent,
  restartAgent,
  createAgentQuickTerminal,
  killAgent,
  terminalWrite,
  terminalResize,
  listTeams,
  getTeamTasks,
  getTeamInbox,
  getSetting,
  setSetting,
  listProviders,
  refreshProviders,
  scanImportableSessions,
  importExternalSessions,
  getUserInfo,
  getNetworkIp,
  hasClaudeConversation,
  agentHasConversation,
  getSessionResumeHealth,
  getSessionResumeHealthBatch,
  getSessionDiagnostics,
  listProviderSubAgents,
  loadQuickNote,
  saveQuickNote,
  deleteQuickNote,
  listQuickNoteParents,
  setSessionRemoteControl,
  setAgentRemoteControl
} from './shared-handlers'
import {
  buildAndroidPairingIntent,
  normalizePairingHost,
  parseRemotePort
} from '../server/remote-network'

interface RemoteApiServer {
  start(): Promise<void>
  stop(): void
  isRunning(): boolean
  getRemoteSessionIds(): string[]
  setAuthToken?(token: string): void
  createPairingCode?(ttlMs?: number): {
    code: string
    expiresAt: number
    protocolVersion: number
  }
  listPairedDevices?(): unknown[]
  revokePairedDevice?(deviceId: string): boolean
}

let globalApiServer: RemoteApiServer | null = null

export function getGlobalApiServer(): RemoteApiServer | null { return globalApiServer }
export function setGlobalApiServer(server: RemoteApiServer): void { globalApiServer = server }

function getPairingHost(bindAddress: string, advertisedHost?: unknown): string {
  if (advertisedHost !== undefined && typeof advertisedHost !== 'string') {
    throw new Error('Phone address must be a string.')
  }
  const wildcardBind = bindAddress === '0.0.0.0' || bindAddress === '::'
  const requestedHost = typeof advertisedHost === 'string' ? advertisedHost.trim() : ''
  const candidate = wildcardBind ? requestedHost || getNetworkIp() : bindAddress
  return normalizePairingHost(candidate)
}

export function registerIPC(
  ptyService: PTYService,
  dbService: DatabaseService,
  worktreeService: WorktreeService,
  fileWatcherService: FileWatcherService,
  updateService?: UpdateService
): void {
  const services: HandlerServices = {
    db: dbService,
    pty: ptyService,
    worktree: worktreeService,
    fileWatcher: fileWatcherService
  }

  getFeatureFlags(dbService)
  ipcMain.handle('system:features', () => getFeatureFlags(dbService))

  // ── Project operations ──────────────────────────────────────

  ipcMain.handle('project:list', () => {
    return listProjects(services)
  })

  // Electron-only: uses dialog.showOpenDialog
  ipcMain.handle('project:add', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select a Project Folder'
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    return addProjectByPath(services, result.filePaths[0])
  })

  ipcMain.handle('system:pick-path', async (_event, options?: {
    title?: string
    mode?: 'file' | 'directory'
    filters?: Array<{ name: string; extensions: string[] }>
  }) => {
    const mode = options?.mode === 'file' ? 'file' : 'directory'
    const result = await dialog.showOpenDialog({
      title: options?.title || (mode === 'file' ? 'Select a File' : 'Select a Folder'),
      properties: mode === 'file' ? ['openFile'] : ['openDirectory'],
      filters: options?.filters
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    return result.filePaths[0]
  })

  ipcMain.handle('project:addPath', (_event, projectPath: string, customName?: string) => {
    return addProjectByPath(services, projectPath, customName)
  })

  // ── Workspace orphan detection ─────────────────────────────

  ipcMain.handle('workspace:scan-orphans', async () => {
    const root = worktreeService.getWorkspacesRoot()

    const projects = dbService.listProjects()
    const knownNames = new Set(projects.map((p: any) => path.basename(p.path)))

    // Load dismissed list
    const dismissedRaw = dbService.getSetting('dismissedWorkspaces')
    const dismissed = new Set<string>(dismissedRaw ? JSON.parse(dismissedRaw) : [])

    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const orphans: { dirName: string; sessionCount: number; fullPath: string; lastModified: string; diskSize: number }[] = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (knownNames.has(entry.name)) continue
      if (dismissed.has(entry.name)) continue

      const dirPath = path.join(root, entry.name)
      // Count child directories (sessions) and gather stats
      let sessionCount = 0
      let lastModified = new Date(0)
      let diskSize = 0
      try {
        const children = await fs.promises.readdir(dirPath, { withFileTypes: true })
        for (const child of children) {
          if (child.isDirectory()) {
            sessionCount++
            try {
              const stat = await fs.promises.stat(path.join(dirPath, child.name))
              if (stat.mtime > lastModified) lastModified = stat.mtime
              diskSize += stat.size
            } catch { /* skip */ }
          }
        }
      } catch { /* skip unreadable */ }

      if (sessionCount > 0) {
        try {
          const dirStat = await fs.promises.stat(dirPath)
          if (dirStat.mtime > lastModified) lastModified = dirStat.mtime
        } catch { continue }
        orphans.push({ dirName: entry.name, sessionCount, fullPath: dirPath, lastModified: lastModified.toISOString(), diskSize })
      }
    }

    return orphans
  })

  ipcMain.handle('workspace:dismiss-orphan', (_event, dirName: string) => {
    const raw = dbService.getSetting('dismissedWorkspaces')
    const list: string[] = raw ? JSON.parse(raw) : []
    if (!list.includes(dirName)) {
      list.push(dirName)
    }
    dbService.setSetting('dismissedWorkspaces', JSON.stringify(list))
  })

  // ── Agent orphan detection ──────────────────────────────────

  ipcMain.handle('workspace:scan-orphan-agents', async () => {
    if (!getFeatureFlags(dbService).standaloneAgents) return []
    const agentsRoot = path.join(getSorcererDataDir(), 'agents')

    const knownAgents = dbService.listAgents()
    const knownIds = new Set(knownAgents.map((a: any) => a.id))

    const dismissedRaw = dbService.getSetting('dismissedAgents')
    const dismissed = new Set<string>(dismissedRaw ? JSON.parse(dismissedRaw) : [])

    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(agentsRoot, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const orphans: { dirName: string; agentName: string; fullPath: string; hasManifest: boolean; manifest?: any; lastModified: string; fileCount: number }[] = []

    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (knownIds.has(entry.name)) continue
      if (dismissed.has(entry.name)) continue

      const dirPath = path.join(agentsRoot, entry.name)
      const manifestPath = path.join(dirPath, 'agent.json')
      let hasManifest = false
      let manifest: any = null
      let agentName = entry.name

      try {
        manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'))
        hasManifest = true
        if (manifest.name) agentName = manifest.name
      } catch { /* manifest is optional */ }

      // Gather directory stats
      let lastModified = new Date(0)
      let fileCount = 0
      try {
        const dirStat = await fs.promises.stat(dirPath)
        lastModified = dirStat.mtime
        const children = await fs.promises.readdir(dirPath)
        fileCount = children.length
        for (const child of children) {
          try {
            const childStat = await fs.promises.stat(path.join(dirPath, child))
            if (childStat.mtime > lastModified) lastModified = childStat.mtime
          } catch { /* skip */ }
        }
      } catch { /* skip */ }

      orphans.push({ dirName: entry.name, agentName, fullPath: dirPath, hasManifest, manifest, lastModified: lastModified.toISOString(), fileCount })
    }

    return orphans
  })

  ipcMain.handle('workspace:dismiss-orphan-agent', (_event, dirName: string) => {
    requireStandaloneAgents(dbService)
    const raw = dbService.getSetting('dismissedAgents')
    const list: string[] = raw ? JSON.parse(raw) : []
    if (!list.includes(dirName)) {
      list.push(dirName)
    }
    dbService.setSetting('dismissedAgents', JSON.stringify(list))
  })

  ipcMain.handle('workspace:delete-orphan', (_event, dirName: string) => {
    const root = worktreeService.getWorkspacesRoot()
    const dirPath = resolveDirectChildDir(root, dirName)
    // Safety: only delete a direct, non-symlink child inside the workspaces root
    if (!dirPath || !fs.existsSync(dirPath) || fs.lstatSync(dirPath).isSymbolicLink()) return
    fs.rmSync(dirPath, { recursive: true, force: true })
  })

  ipcMain.handle('workspace:delete-orphan-agent', (_event, dirName: string) => {
    requireStandaloneAgents(dbService)
    const agentsRoot = path.join(getSorcererDataDir(), 'agents')
    const dirPath = resolveDirectChildDir(agentsRoot, dirName)
    // Safety: only delete a direct, non-symlink child inside the agents root
    if (!dirPath || !fs.existsSync(dirPath) || fs.lstatSync(dirPath).isSymbolicLink()) return
    fs.rmSync(dirPath, { recursive: true, force: true })
  })

  ipcMain.handle('project:reorder', (_event, projectIds: string[]) => {
    dbService.reorderProjects(projectIds)
  })

  // ── Project group operations ───────────────────────────────

  ipcMain.handle('project-group:list', () => {
    return dbService.listProjectGroups()
  })

  ipcMain.handle('project-group:add', (_event, name: string) => {
    const id = uuidv4()
    return dbService.addProjectGroup(id, name)
  })

  ipcMain.handle('project-group:update', (_event, id: string, updates: { name?: string }) => {
    return dbService.updateProjectGroup(id, updates)
  })

  ipcMain.handle('project-group:remove', (_event, id: string) => {
    dbService.removeProjectGroup(id)
  })

  ipcMain.handle('project-group:reorder', (_event, groupIds: string[]) => {
    dbService.reorderProjectGroups(groupIds)
  })

  ipcMain.handle('project:update', (_event, id: string, updates: any) => {
    return updateProject(services, id, updates)
  })

  ipcMain.handle('project:remove', (_event, id: string) => {
    return removeProject(services, id)
  })

  ipcMain.handle('project:sync-worktrees', async (_event, projectId: string) => {
    return syncWorktrees(services, projectId)
  })

  ipcMain.handle('project:git-status', async (_event, projectPath: string) => {
    return getProjectGitStatus(services, projectPath)
  })

  ipcMain.handle('project:check-git', (_event, projectId: string) => {
    return checkProjectGit(services, projectId)
  })

  // ── Session operations ──────────────────────────────────────

  // Load custom shell setting on startup
  const customShell = dbService.getSetting('shell')
  if (customShell) {
    ptyService.setCustomShell(customShell)
  }

  ipcMain.handle('session:list', (_event, projectId?: string) => {
    return listSessions(services, projectId)
  })

  ipcMain.handle('session:create', (_e, projectId: string, name: string, useMainRepo?: boolean, bypassPermissions?: boolean, remoteControl?: boolean, provider?: string, model?: string) => {
    return createSession(services, projectId, name, useMainRepo, bypassPermissions, remoteControl, provider, model)
  })

  ipcMain.handle('provider:list', () => {
    return listProviders(services)
  })

  ipcMain.handle('provider:refresh', () => {
    return refreshProviders(services)
  })

  ipcMain.handle('session:spawn-shell', (_event, sessionId: string, cwd: string) => {
    return spawnShell(services, sessionId, cwd)
  })

  ipcMain.handle('session:create-quick-terminal', async (_event, sourceSessionId: string) => {
    return createQuickTerminal(services, sourceSessionId)
  })

  ipcMain.handle('session:create-project-quick-terminal', async (_event, projectId: string) => {
    const project = dbService.getProject(projectId)
    if (!project) throw new Error('Project not found')

    // Generate unique name
    const projectSessions = dbService.listSessions(projectId)
    const terminalNames = projectSessions
      .filter((s: any) => s.type === 'quick-terminal' && s.status !== 'deleted')
      .map((s: any) => s.name as string)
    let name = 'Terminal'
    if (terminalNames.includes(name)) {
      let n = 2
      while (terminalNames.includes(`Terminal (${n})`)) n++
      name = `Terminal (${n})`
    }

    // Get current branch
    let branch = 'main'
    try {
      branch = (await simpleGit(project.path as string).revparse(['--abbrev-ref', 'HEAD'])).trim()
    } catch { /* fallback to main */ }

    const id = uuidv4()
    const session = dbService.addSession({
      id,
      project_id: projectId,
      name,
      branch,
      worktree_path: project.path as string,
      type: 'quick-terminal'
    })

    // Spawn plain shell in project root
    await ptyService.spawn(id, project.path as string)
    const pid = ptyService.getPid(id)
    return pid ? persistTerminalLaunch(ptyService, id, () => dbService.updateSession(id, { pid })) : session
  })

  ipcMain.handle('session:rename', (_event, sessionId: string, newName: string) => {
    return renameSession(services, sessionId, newName)
  })

  ipcMain.handle('session:kill', (_event, sessionId: string) => {
    return killSession(services, sessionId)
  })

  ipcMain.handle('session:manage', (_event, command: WorkspaceCommand) => {
    return manageWorkspaceSession(services, command)
  })

  ipcMain.handle('session:archive', async (_event, sessionId: string) => {
    return archiveSession(services, sessionId)
  })

  ipcMain.handle('session:delete', async (_event, sessionId: string) => {
    return deleteSession(services, sessionId)
  })

  ipcMain.handle('session:restart', async (_event, sessionId: string) => {
    return restartSession(services, sessionId)
  })

  ipcMain.handle('session:resume', async (_event, sessionId: string) => {
    return resumeSession(services, sessionId)
  })

  ipcMain.handle('session:resume-health', (_event, sessionId: string) => {
    return getSessionResumeHealth(services, sessionId)
  })

  ipcMain.handle('session:resume-health-batch', (_event, sessionIds: unknown, mode?: unknown) => {
    return getSessionResumeHealthBatch(services, sessionIds, mode)
  })

  ipcMain.handle('session:diagnostics', (_event, sessionId: string) => {
    return getSessionDiagnostics(services, sessionId)
  })

  ipcMain.handle('session:list-provider-subagents', (_event, sessionId: string) => {
    return listProviderSubAgents(services, sessionId)
  })

  ipcMain.handle('session:scan-imports', (_event, projectId?: string) => {
    return scanImportableSessions(services, projectId)
  })

  ipcMain.handle('session:import', (_event, candidateIds: string[]) => {
    return importExternalSessions(services, candidateIds)
  })

  ipcMain.handle('session:has-conversation', (_event, sessionId: string) => {
    const session = dbService.getSession(sessionId)
    if (!session) return false
    // Use worktree path if it exists, otherwise fall back to project path
    const cwd = fs.existsSync(session.worktree_path as string)
      ? (session.worktree_path as string)
      : (dbService.getProject(session.project_id as string)?.path as string)
    if (!cwd) return false
    return hasClaudeConversation(cwd)
  })

  ipcMain.handle('session:set-team', (_event, sessionId: string, teamName: string | null) => {
    return setSessionTeam(services, sessionId, teamName)
  })

  ipcMain.handle('session:push-branch', async (_event, sessionId: string) => {
    return pushSessionBranch(services, sessionId)
  })

  // Electron-only: uses shell.openExternal
  ipcMain.handle('session:open-remote', async (_event, sessionId: string) => {
    const session = dbService.getSession(sessionId)
    if (!session) throw new Error('Session not found')
    const project = dbService.getProject(session.project_id as string)
    if (!project) throw new Error('Project not found')

    const url = await worktreeService.getRemoteUrl(project.path as string)
    if (url) {
      if (!isExternalWebUrl(url)) {
        return { opened: false, error: 'The remote URL must use HTTP or HTTPS to open in a browser' }
      }
      await shell.openExternal(url)
      return { opened: true, url }
    }
    return { opened: false, error: 'No remote URL found' }
  })

  ipcMain.handle('session:check-delete-safety', async (_event, sessionId: string) => {
    return checkDeleteSafety(services, sessionId)
  })

  ipcMain.handle('session:git-status', async (_event, sessionId: string) => {
    return getSessionGitStatus(services, sessionId)
  })

  ipcMain.handle('session:divergence', async (_event, sessionId: string) => {
    const session = dbService.getSession(sessionId)
    if (!session || !session.branch || session.type === 'quick-terminal') return null

    const project = dbService.getProject(session.project_id as string)
    if (!project) return null

    // Skip direct sessions (worktree_path === project.path)
    if (session.worktree_path === project.path) return null

    try {
      const git = simpleGit(project.path as string)

      // Find the default branch
      let defaultBranch = 'main'
      try {
        const branches = await git.branch()
        if (branches.all.includes('master') && !branches.all.includes('main')) {
          defaultBranch = 'master'
        }
      } catch { /* use main */ }

      const branch = session.branch as string
      const behind = await git.raw(['rev-list', '--count', `${branch}..${defaultBranch}`]).catch(() => '0')
      const ahead = await git.raw(['rev-list', '--count', `${defaultBranch}..${branch}`]).catch(() => '0')

      return {
        behind: parseInt(behind.trim()) || 0,
        ahead: parseInt(ahead.trim()) || 0
      }
    } catch {
      return null
    }
  })

  ipcMain.handle('session:land-on-main', async (_event, sessionId: string) => {
    return landOnMain(services, sessionId)
  })

  ipcMain.handle('session:restore', (_event, sessionId: string) => {
    return restoreSession(services, sessionId)
  })

  ipcMain.handle('session:set-remote-control', (_event, sessionId: string, enabled: boolean) => {
    return setSessionRemoteControl(services, sessionId, enabled)
  })

  // ── Agent group operations ──────────────────────────────────

  ipcMain.handle('agent-group:list', () => {
    if (!getFeatureFlags(dbService).standaloneAgents) return []
    return dbService.listAgentGroups()
  })

  ipcMain.handle('agent-group:add', (_event, name: string) => {
    requireStandaloneAgents(dbService)
    const id = uuidv4()
    return dbService.addAgentGroup(id, name)
  })

  ipcMain.handle('agent-group:update', (_event, id: string, updates: { name?: string }) => {
    requireStandaloneAgents(dbService)
    return dbService.updateAgentGroup(id, updates)
  })

  ipcMain.handle('agent-group:remove', (_event, id: string) => {
    requireStandaloneAgents(dbService)
    dbService.removeAgentGroup(id)
  })

  ipcMain.handle('agent-group:reorder', (_event, groupIds: string[]) => {
    requireStandaloneAgents(dbService)
    dbService.reorderAgentGroups(groupIds)
  })

  // ── Agent operations ───────────────────────────────────────

  ipcMain.handle('agent:list', () => {
    return listAgents(services)
  })

  ipcMain.handle('agent:add', (_event, data: {
    id?: string; name: string; description?: string; system_prompt?: string; mcp_config?: string;
    bypass_permissions?: boolean; remote_control?: boolean;
    mission?: string; auto_start?: boolean; auto_restart?: boolean; restart_delay?: number; max_restarts?: number; schedule_minutes?: number;
    provider?: string; model?: string
  }) => {
    return addAgent(services, data)
  })

  ipcMain.handle('agent:update', (_event, id: string, updates: any) => {
    return updateAgentHandler(services, id, updates)
  })

  ipcMain.handle('agent:remove', (_event, id: string) => {
    return removeAgent(services, id)
  })

  ipcMain.handle('agent:start', (_event, agentId: string) => {
    return startAgent(services, agentId)
  })

  ipcMain.handle('agent:resume', (_event, agentId: string) => {
    return resumeAgent(services, agentId)
  })

  ipcMain.handle('agent:has-conversation', (_event, agentId: string) => {
    return agentHasConversation(services, agentId)
  })

  ipcMain.handle('agent:restart', (_event, agentId: string) => {
    return restartAgent(services, agentId)
  })

  ipcMain.handle('agent:create-quick-terminal', (_event, agentId: string) => {
    return createAgentQuickTerminal(services, agentId)
  })

  ipcMain.handle('agent:kill', (_event, agentId: string) => {
    return killAgent(services, agentId)
  })

  ipcMain.handle('agent:set-remote-control', (_event, agentId: string, enabled: boolean) => {
    return setAgentRemoteControl(services, agentId, enabled)
  })

  ipcMain.handle('agent:list-runs', (_event, agentId: string, limit?: number) => {
    if (!getFeatureFlags(dbService).standaloneAgents) return []
    return dbService.listAgentRuns(agentId, limit || 20)
  })

  ipcMain.handle('agent:latest-run', (_event, agentId: string) => {
    if (!getFeatureFlags(dbService).standaloneAgents) return null
    return dbService.getLatestAgentRun(agentId)
  })

  // ── Terminal I/O ────────────────────────────────────────────

  ipcMain.on('terminal:attach', ({ sender }, sessionId: string, attachment: number) => {
    if (sender.isDestroyed()) return
    // Append and send happen in the same turn in PTYService. Reply synchronously
    // on that stream so everything before this marker is already in the snapshot.
    sender.send(`terminal:data:${sessionId}`, ptyService.scrollback.getScrollback(sessionId), attachment)
  })

  ipcMain.on('terminal:write', (_event, sessionId: string, data: string) => {
    terminalWrite(services, sessionId, data)
  })

  ipcMain.on('terminal:resize', (_event, sessionId: string, cols: number, rows: number) => {
    terminalResize(services, sessionId, cols, rows)
  })

  // ── Team/agent monitoring ───────────────────────────────────

  ipcMain.handle('teams:list', () => {
    return listTeams(services)
  })

  ipcMain.handle('teams:tasks', (_event, teamName: string) => {
    return getTeamTasks(services, teamName)
  })

  ipcMain.handle('teams:inbox', (_event, teamName: string, agentName: string) => {
    return getTeamInbox(services, teamName, agentName)
  })

  // ── Settings ────────────────────────────────────────────────

  ipcMain.handle('settings:get', (_event, key: string) => {
    return getSetting(services, key)
  })

  ipcMain.handle('settings:set', ({ sender }, key: string, value: string) => {
    setSetting(services, key, value)
    if (key === 'terminalFontSize') {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && win.webContents !== sender) {
          win.webContents.send('terminal:font-size', Number(value))
        }
      }
    }
  })

  ipcMain.handle('inbox:list', () => listInboxItems(services))
  ipcMain.handle('inbox:create', (_event, input: InboxCreateInput) => createInboxItem(services, input))
  ipcMain.handle('inbox:update', (_event, id: string, input: InboxUpdateInput) => updateInboxItem(services, id, input))
  ipcMain.handle('inbox:reorder', (_event, id: string, targetId: string) => reorderInboxItem(services, id, targetId))
  ipcMain.handle('inbox:delete', (_event, id: string) => deleteInboxItem(services, id))

  // ── Notepad ─────────────────────────────────────────────────

  ipcMain.handle('notepad:list', () => listNotepadNotes(services))
  ipcMain.handle('notepad:create', (_event, input?: NotepadCreateInput) => createNotepadNote(services, input))
  ipcMain.handle('notepad:update', (_event, id: string, input: NotepadUpdateInput) => updateNotepadNote(services, id, input))
  ipcMain.handle('notepad:delete', (_event, id: string) => deleteNotepadNote(services, id))

  // ── Quick Notes ─────────────────────────────────────────────

  ipcMain.handle('quick-notes:load', (_event, parentId: string, parentType: string) => {
    return loadQuickNote(services, parentId, parentType)
  })

  ipcMain.handle('quick-notes:save', (_event, id: string, parentId: string, parentType: string, content: string) => {
    return saveQuickNote(services, id, parentId, parentType, content)
  })

  ipcMain.handle('quick-notes:delete', (_event, parentId: string, parentType: string) => {
    return deleteQuickNote(services, parentId, parentType)
  })

  ipcMain.handle('quick-notes:list-parents', () => {
    return listQuickNoteParents(services)
  })

  // ── Briefing ──────────────────────────────────────────────

  ipcMain.handle('briefing:generate', async () => {
    const { generateBriefing } = await import('../services/briefing-service')
    const result = await generateBriefing(dbService, ptyService)

    // Auto-save successful briefings to archive
    if (result.text && !result.error) {
      const id = uuidv4()
      dbService.saveBriefing(id, result.text, result.provider, result.model)
    }

    return result
  })

  ipcMain.handle('briefing:list', (_event, limit?: number) => {
    return dbService.listBriefings(limit || 20)
  })

  ipcMain.handle('briefing:delete', (_event, id: string) => {
    dbService.deleteBriefing(id)
  })

  // ── Update check ───────────────────────────────────────────

  // These controls deliberately live only in desktop IPC, never the remote RPC
  // handler table. Validate the top-level local renderer on every invocation.
  const updates = updateService ?? new UpdateService({ getSetting: (key) => dbService.getSetting(key) })
  const requireUpdateSender = (event: Electron.IpcMainInvokeEvent) => {
    if (!isTrustedUpdateSender(event)) throw new Error('Updates are only available in the local Sorcerer window.')
  }
  ipcMain.handle('system:updates:get-state', (event) => {
    requireUpdateSender(event)
    return updates.getState()
  })
  ipcMain.handle('system:updates:check', (event) => {
    requireUpdateSender(event)
    return updates.check()
  })
  ipcMain.handle('system:updates:download', (event) => {
    requireUpdateSender(event)
    return updates.download()
  })
  ipcMain.handle('system:updates:install', (event) => {
    requireUpdateSender(event)
    return updates.install()
  })
  ipcMain.handle('system:check-update', async (event) => {
    requireUpdateSender(event)
    const state = await updates.check()
    if (state.status === 'error') throw new Error(state.error)
    return state.version && state.url ? { version: state.version, url: state.url } : null
  })

  // ── Claude integration stats ───────────────────────────────

  ipcMain.handle('system:claude-stats', () => {
    const statsPath = path.join(os.homedir(), '.claude', 'stats-cache.json')
    if (!fs.existsSync(statsPath)) return null
    try {
      const raw = fs.readFileSync(statsPath, 'utf8')
      const data = JSON.parse(raw)

      const today = new Date().toISOString().slice(0, 10)
      const todayActivity = data.dailyActivity?.find((d: any) => d.date === today)
      const todayTokens = data.dailyModelTokens?.find((d: any) => d.date === today)

      // Sum tokens across all models for today
      let todayTotalTokens = 0
      if (todayTokens?.tokensByModel) {
        for (const count of Object.values(todayTokens.tokensByModel)) {
          todayTotalTokens += count as number
        }
      }

      // 7-day totals
      const sevenDaysAgo = new Date()
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)
      const sevenDayStr = sevenDaysAgo.toISOString().slice(0, 10)

      let weekMessages = 0
      let weekToolCalls = 0
      let weekTokens = 0
      for (const day of (data.dailyActivity || [])) {
        if (day.date >= sevenDayStr) {
          weekMessages += day.messageCount
          weekToolCalls += day.toolCallCount
        }
      }
      for (const day of (data.dailyModelTokens || [])) {
        if (day.date >= sevenDayStr && day.tokensByModel) {
          for (const count of Object.values(day.tokensByModel)) {
            weekTokens += count as number
          }
        }
      }

      // Read subscription/tier info from credentials
      let subscriptionType = ''
      let rateLimitTier = ''
      try {
        const credsPath = path.join(os.homedir(), '.claude', '.credentials.json')
        if (fs.existsSync(credsPath)) {
          const creds = JSON.parse(fs.readFileSync(credsPath, 'utf8'))
          const oauth = creds.claudeAiOauth || {}
          subscriptionType = oauth.subscriptionType || ''
          rateLimitTier = oauth.rateLimitTier || ''
        }
      } catch { /* ignore */ }

      return {
        today: {
          messages: todayActivity?.messageCount || 0,
          sessions: todayActivity?.sessionCount || 0,
          toolCalls: todayActivity?.toolCallCount || 0,
          tokens: todayTotalTokens
        },
        week: {
          messages: weekMessages,
          toolCalls: weekToolCalls,
          tokens: weekTokens
        },
        allTime: {
          totalSessions: data.totalSessions || 0,
          totalMessages: data.totalMessages || 0,
          firstSessionDate: data.firstSessionDate || null
        },
        subscription: subscriptionType,
        rateLimitTier
      }
    } catch {
      return null
    }
  })

  // ── System info ─────────────────────────────────────────────

  ipcMain.handle('system:userInfo', () => {
    return getUserInfo()
  })

  ipcMain.handle('system:networkIp', () => {
    return getNetworkIp()
  })

  ipcMain.handle('system:workspaces-root', () => {
    return worktreeService.getWorkspacesRoot()
  })

  // ── Remote access ──────────────────────────────────────────

  ipcMain.handle('remote:remoteSessionIds', () => {
    return globalApiServer?.getRemoteSessionIds?.() ?? []
  })

  ipcMain.handle('remote:status', () => {
    return {
      running: globalApiServer?.isRunning() ?? false,
      port: dbService.getSetting('remotePort') || '7437',
      bindAddress: dbService.getSetting('remoteBindAddress') || '127.0.0.1',
      advertisedHost: dbService.getSetting('remoteAdvertisedHost') || '',
      token: dbService.getSetting('remoteAuthToken') || ''
    }
  })

  ipcMain.handle('remote:enable', async () => {
    const { ApiServer } = await import('../server/api-server')
    const { getOrCreateAuthToken } = await import('../server/auth')

    const port = parseRemotePort(dbService.getSetting('remotePort') || '7437')
    const bindAddress = dbService.getSetting('remoteBindAddress') || '127.0.0.1'
    const authToken = getOrCreateAuthToken(dbService)

    if (globalApiServer) globalApiServer.stop()
    globalApiServer = new ApiServer(services, { port, bindAddress, authToken })
    await globalApiServer.start()
    dbService.setSetting('remoteEnabled', 'true')
    return { port, bindAddress, token: authToken }
  })

  ipcMain.handle('remote:disable', () => {
    if (globalApiServer) { globalApiServer.stop(); globalApiServer = null }
    dbService.setSetting('remoteEnabled', 'false')
  })

  ipcMain.handle('remote:regenerate-token', async () => {
    const { regenerateAuthToken } = await import('../server/auth')
    const token = regenerateAuthToken(dbService)

    // Token rotation must invalidate the old credential immediately. Older
    // ApiServer implementations did not observe the value written to settings
    // until the next app restart, so prefer the live update API and retain a
    // restart fallback for compatibility.
    if (globalApiServer?.isRunning()) {
      if (globalApiServer.setAuthToken) {
        globalApiServer.setAuthToken(token)
      } else {
        const { ApiServer } = await import('../server/api-server')
        const port = parseRemotePort(dbService.getSetting('remotePort') || '7437')
        const bindAddress = dbService.getSetting('remoteBindAddress') || '127.0.0.1'
        globalApiServer.stop()
        globalApiServer = new ApiServer(services, { port, bindAddress, authToken: token })
        try {
          await globalApiServer.start()
        } catch (error) {
          dbService.setSetting('remoteEnabled', 'false')
          throw error
        }
      }
    }

    return token
  })

  ipcMain.handle('remote:update-config', (_event, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Remote configuration must be an object.')
    }
    const config = value as Record<string, unknown>

    const port = config.port === undefined ? undefined : parseRemotePort(config.port, 1024)
    const bindAddress = config.bindAddress
    if (
      bindAddress !== undefined &&
      (typeof bindAddress !== 'string' || !['127.0.0.1', '0.0.0.0', '::1', '::'].includes(bindAddress))
    ) {
      throw new Error('Bind address must be a supported loopback or wildcard address.')
    }
    const advertisedHost = config.advertisedHost === undefined
      ? undefined
      : typeof config.advertisedHost === 'string' && config.advertisedHost.trim() === ''
        ? ''
        : normalizePairingHost(config.advertisedHost)

    // Validate every supplied field before persisting any of them, so an
    // invalid multi-field update cannot leave a partially changed config.
    if (port !== undefined) dbService.setSetting('remotePort', String(port))
    if (typeof bindAddress === 'string') dbService.setSetting('remoteBindAddress', bindAddress)
    if (advertisedHost !== undefined) dbService.setSetting('remoteAdvertisedHost', advertisedHost)
  })

  ipcMain.handle('remote:create-pairing-code', (_event, advertisedHost?: unknown) => {
    if (!globalApiServer?.isRunning() || !globalApiServer.createPairingCode) {
      throw new Error('Start remote access before pairing an Android device.')
    }

    const bindAddress = dbService.getSetting('remoteBindAddress') || '127.0.0.1'
    const host = getPairingHost(
      bindAddress,
      advertisedHost || dbService.getSetting('remoteAdvertisedHost')
    )
    const port = parseRemotePort(dbService.getSetting('remotePort') || '7437')
    const pairing = globalApiServer.createPairingCode(2 * 60 * 1000)
    // Pin QR dispatch to the production package. A bare custom-scheme URL can
    // be claimed by another installed app, which could race to redeem the
    // one-time code before Sorcerer Remote receives it.
    const deepLink = buildAndroidPairingIntent({
      scheme: 'http',
      host,
      port,
      code: pairing.code,
      protocolVersion: pairing.protocolVersion
    })

    return {
      ...pairing,
      scheme: 'http' as const,
      host,
      port,
      deepLink
    }
  })

  ipcMain.handle('remote:list-paired-devices', () => {
    return dbService.listMobileDevices()
  })

  ipcMain.handle('remote:revoke-paired-device', (_event, deviceId: string) => {
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      throw new Error('A device ID is required.')
    }

    // The running server owns active mobile sockets, so let it apply the
    // revocation immediately. The database fallback keeps device management
    // available while remote access is stopped.
    return globalApiServer?.revokePairedDevice?.(deviceId)
      ?? dbService.revokeMobileDevice(deviceId)
  })

  ipcMain.handle('system:accountPicture', async () => {
    // Windows: read account picture path from registry
    if (process.platform !== 'win32') return null
    try {
      const { execFile } = await import('child_process')
      const { promisify } = await import('util')
      const queryRegistry = promisify(execFile)
      const options = { encoding: 'utf8' as const, timeout: 4000, windowsHide: true }
      const regPath = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AccountPicture\\Users'
      const { stdout: sidOutput } = await queryRegistry('reg.exe', ['query', regPath, '/f', '*', '/k'], options)
      // Find the SID subkey for the current user
      const sidMatch = sidOutput.match(new RegExp(`${regPath.replace(/\\/g, '\\\\')}\\\\(S-[\\d-]+)`, 'i'))
      if (!sidMatch) return null
      const sid = sidMatch[1]
      // Query the Image96 value (good size for avatars)
      const { stdout: imgOutput } = await queryRegistry('reg.exe', ['query', `${regPath}\\${sid}`, '/v', 'Image96'], options)
      const pathMatch = imgOutput.match(/Image96\s+REG_SZ\s+(.+)/i)
      if (!pathMatch) return null
      const imgPath = pathMatch[1].trim()
      const buf = await fs.promises.readFile(imgPath)
      const ext = path.extname(imgPath).slice(1) || 'jpg'
      return `data:image/${ext};base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  })
}
