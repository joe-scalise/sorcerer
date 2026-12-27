import { getFeatureFlags } from './features'
/**
 * Agent Orchestrator — Schedules and runs autonomous agent missions.
 *
 * Instead of bending any provider CLI into a daemon, Sorcerer acts as the
 * orchestration layer: it runs the mission on a schedule, captures the
 * output, stores results, and notifies the user.
 *
 * Each run launches the selected provider with the mission and any
 * provider-specific resume behavior. Output is captured via the
 * scrollback buffer and stored in the agent_runs table.
 */

import { BrowserWindow } from 'electron'
import { v4 as uuidv4 } from 'uuid'
import path from 'path'
import fs from 'fs'
import { DatabaseService } from './database-service'
import { getSorcererDataDir } from './data-dir'
import { PTYService } from './pty-service'
import { persistTerminalLaunch } from './terminal-launch'
import { clearProviderLaunchExclusions, collectProviderExcludeIds, ensureProviderTrust, snapshotProviderLaunchExclusions } from '../ipc/shared-handlers'
import { findProviderRunner, isDeprecatedProvider, requireProviderRunner, shouldSkipProviderUpdateChecks } from './provider-runners'
import { resolveLaunchModel } from './provider-registry'

interface RunningAgent {
  agentId: string
  startedAt: number
}

export class AgentOrchestrator {
  private db: DatabaseService
  private pty: PTYService
  private mainWindow: BrowserWindow | null
  private pollInterval: ReturnType<typeof setInterval> | null = null
  private initialCheckTimer: ReturnType<typeof setTimeout> | null = null
  private missionInputTimers = new Set<ReturnType<typeof setTimeout>>()
  private exitListenerRegistered = false
  private launchingAgents = new Set<string>()
  private runningAgents = new Map<string, RunningAgent>()

  constructor(
    db: DatabaseService,
    pty: PTYService,
    mainWindow: BrowserWindow | null
  ) {
    this.db = db
    this.pty = pty
    this.mainWindow = mainWindow
  }

  /**
   * Start the orchestrator — polls every 30 seconds for agents due to run.
   */
  start(): void {
    if (!getFeatureFlags(this.db).standaloneAgents || this.pollInterval) return
    console.log('[orchestrator] Started')

    // Initial check after 5 seconds (let app finish loading)
    this.initialCheckTimer = setTimeout(() => {
      this.initialCheckTimer = null
      this.checkSchedule()
    }, 5000)

    // Then poll every 30 seconds
    this.pollInterval = setInterval(() => this.checkSchedule(), 30_000)

    // Keep one subscription across stop/resume. It must remain active while
    // stopped so update shutdown can still persist already-running agents.
    if (!this.exitListenerRegistered) {
      this.exitListenerRegistered = true
      this.pty.onExit((sessionId, exitCode) => {
        const running = this.runningAgents.get(sessionId)
        if (!running) return
        try {
          this.handleRunComplete(sessionId, exitCode, running.startedAt)
        } catch (err) {
          console.error(`[orchestrator] Failed to complete agent run ${sessionId}:`, err)
          this.runningAgents.delete(sessionId)
          // PTYService collects listener errors so update shutdown cannot
          // report success when the completed run was not persisted.
          throw err
        }
      })
    }
  }

  stop(): void {
    if (this.initialCheckTimer) {
      clearTimeout(this.initialCheckTimer)
      this.initialCheckTimer = null
    }
    if (this.pollInterval) {
      clearInterval(this.pollInterval)
      this.pollInterval = null
    }
    for (const timer of this.missionInputTimers) clearTimeout(timer)
    this.missionInputTimers.clear()
    console.log('[orchestrator] Stopped')
  }

  /**
   * Check which agents are due to run based on their schedule.
   */
  private checkSchedule(): void {
    if (!this.pollInterval) return
    const agents = this.db.listAgents()
    const now = Math.floor(Date.now() / 1000)

    for (const agent of agents) {
      // Skip agents without a mission or schedule
      if (!agent.mission || !agent.schedule_minutes || agent.schedule_minutes <= 0) continue

      // Skip deprecated providers (e.g. legacy gemini agents)
      if (isDeprecatedProvider(agent.provider as string | undefined)) continue

      // Skip if already running
      if (this.runningAgents.has(agent.id)) continue
      if (this.pty.isRunning(agent.id)) continue

      // Check if it's time to run
      const lastRun = (agent.last_run_at as number) || 0
      const intervalSeconds = (agent.schedule_minutes as number) * 60
      const nextRunAt = lastRun + intervalSeconds

      if (now >= nextRunAt) {
        void this.runAgent(agent).catch(error => {
          console.error(`[orchestrator] Failed to launch agent ${agent.id}:`, error)
          try {
            this.db.updateAgent(agent.id, { status: 'idle', pid: null, last_run_at: now })
          } catch (saveError) {
            console.error(`[orchestrator] Could not save failed launch for ${agent.id}:`, saveError)
          }
        })
      }
    }
  }

  /**
   * Execute an agent's mission.
   */
  private async runAgent(agent: any): Promise<void> {
    const schedule = this.pollInterval
    if (!schedule || this.launchingAgents.has(agent.id)) return
    this.launchingAgents.add(agent.id)
    try {
      await this.launchAgent(agent, schedule)
    } finally {
      this.launchingAgents.delete(agent.id)
    }
  }

  private async launchAgent(agent: any, schedule: ReturnType<typeof setInterval>): Promise<void> {
    const agentId = agent.id as string
    const providerId = (agent.provider as string) || 'claude'
    const runner = requireProviderRunner(providerId)
    const cwd = path.join(getSorcererDataDir(), 'agents', agentId)
    fs.mkdirSync(cwd, { recursive: true })

    const resolvedModel = await resolveLaunchModel(this.db, providerId, agent.model as string)
    if (this.pollInterval !== schedule || this.pty.launchesBlocked || this.pty.isRunning(agentId) || !this.db.getAgent(agentId)) return

    ensureProviderTrust(providerId, cwd)

    const latestRun = this.db.getLatestAgentRun(agentId)
    const hasHistory = latestRun !== undefined

    const skipUpdateChecks = shouldSkipProviderUpdateChecks((key) => this.db.getSetting(key), runner.id)
    const args = runner.getArgs({
      mission: agent.mission as string,
      systemPrompt: agent.system_prompt as string,
      mcpConfig: agent.mcp_config as string,
      bypassPermissions: agent.bypass_permissions !== 0,
      hasHistory,
      model: resolvedModel,
      skipUpdateChecks
    })

    let providerSessionId: string | null | undefined
    let restoreLaunchExclusions: (() => void) | undefined
    let shouldClearLaunchExclusions = false
    if (runner.sessionBackend) {
      let plan: Awaited<ReturnType<NonNullable<typeof runner.sessionBackend>['fresh']>>
      if (agent.provider_session_id) {
        plan = runner.sessionBackend.resume(agent.provider_session_id, cwd)
        shouldClearLaunchExclusions = true
      } else if (hasHistory && runner.sessionBackend.capture) {
        const excludeIds = collectProviderExcludeIds(this.db, providerId, agentId)
        const capturedId = runner.sessionBackend.capture({
          cwd,
          startedAt: (latestRun?.started_at as number | null | undefined) ?? (agent.last_run_at as number | null | undefined) ?? (agent.created_at as number | null | undefined) ?? null,
          excludeIds
        })
        plan = runner.sessionBackend.resume(capturedId, cwd)
        shouldClearLaunchExclusions = Boolean(plan.id)
      } else {
        plan = await runner.sessionBackend.fresh()
        if (plan.id) {
          shouldClearLaunchExclusions = true
        } else if (runner.sessionBackend.capture) {
          restoreLaunchExclusions = snapshotProviderLaunchExclusions(
            this.db,
            providerId,
            agentId,
            runner.sessionBackend,
            cwd,
            [agent.provider_session_id as string | null | undefined]
          )
        }
      }
      if (this.pollInterval !== schedule || this.pty.launchesBlocked || this.pty.isRunning(agentId) || !this.db.getAgent(agentId)) {
        restoreLaunchExclusions?.()
        return
      }
      args.push(...plan.args)
      providerSessionId = plan.id ?? null
    }

    const startedAt = Math.floor(Date.now() / 1000)
    const running = { agentId, startedAt }
    this.runningAgents.set(agentId, running)

    console.log(`[orchestrator] Running agent: ${agent.name} (provider: ${providerId}, ${hasHistory ? 'continue' : 'fresh'})`)

    try {
      await this.pty.spawn(agentId, cwd, {
        command: runner.resolveBinary(), args, env: runner.getEnv(agentId, { skipUpdateChecks })
      })
    } catch (error) {
      restoreLaunchExclusions?.()
      this.runningAgents.delete(agentId)
      throw error
    }

    const pid = this.pty.getPid(agentId)
    await persistTerminalLaunch(this.pty, agentId, () => this.db.updateAgent(agentId, {
      status: 'active', pid: pid ?? null, last_run_at: startedAt, model: resolvedModel, provider_session_id: providerSessionId
    }))
    if (shouldClearLaunchExclusions) {
      clearProviderLaunchExclusions(this.db, agentId)
    }

    // Notify renderer
    this.notifyRenderer('agent:restarted', agentId, 'active', pid ?? null)

    // If continuing with Claude, send the mission as input after Claude loads
    if (hasHistory && providerId === 'claude') {
      const timer = setTimeout(() => {
        this.missionInputTimers.delete(timer)
        if (this.pollInterval && this.runningAgents.get(agentId) === running && this.pty.isRunning(agentId)) {
          this.pty.write(agentId, agent.mission + '\n')
        }
      }, 5000)
      this.missionInputTimers.add(timer)
    }
  }

  /**
   * Handle an agent run completing — capture output, analyze, decide, act.
   */
  private handleRunComplete(agentId: string, exitCode: number, startedAt: number): void {
    const completedAt = Math.floor(Date.now() / 1000)
    const durationMs = (completedAt - startedAt) * 1000

    // ── Capture ────────────────────────────────────────────────
    const output = this.pty.scrollback.getScrollback(agentId)
    const cleanOutput = output
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
      .replace(/\r/g, '')
      .trim()

    // Save run to DB
    const runId = uuidv4()
    this.db.saveAgentRun({
      id: runId,
      agent_id: agentId,
      output: cleanOutput,
      exit_code: exitCode,
      started_at: startedAt,
      completed_at: completedAt,
      duration_ms: durationMs
    })

    this.runningAgents.delete(agentId)
    const agent = this.db.getAgent(agentId)
    console.log(`[orchestrator] Agent "${agent?.name}" completed (exit ${exitCode}, ${Math.round(durationMs / 1000)}s)`)

    // ── Decision layer ─────────────────────────────────────────
    // Compare this run's output with the previous run to detect changes
    const runs = this.db.listAgentRuns(agentId, 2)
    const previousRun = runs.length > 1 ? runs[1] : null
    const hasNewFindings = previousRun
      ? cleanOutput !== (previousRun.output as string) && cleanOutput.length > 0
      : cleanOutput.length > 0

    const isError = exitCode !== 0
    const isFirstRun = !previousRun
    const outputChanged = hasNewFindings

    // ── Action layer ───────────────────────────────────────────
    // Update agent status (and capture runtime-allocated conversation IDs)
    const updates: Parameters<DatabaseService['updateAgent']>[1] = { status: 'idle', pid: null, last_run_at: completedAt }
    if (agent && !agent.provider_session_id) {
      const providerId = (agent.provider as string) || 'claude'
      const backend = findProviderRunner(providerId)?.sessionBackend
      if (backend?.capture) {
        const cwd = path.join(getSorcererDataDir(), 'agents', agentId)
        const capturedId = backend.capture({
          cwd,
          startedAt,
          excludeIds: collectProviderExcludeIds(this.db, providerId, agentId)
        })
        if (capturedId) {
          updates.provider_session_id = capturedId
        }
      }
    }
    this.db.updateAgent(agentId, updates)
    if (updates.provider_session_id) {
      clearProviderLaunchExclusions(this.db, agentId)
    }
    this.notifyRenderer('agent:restarted', agentId, 'idle', null)

    if (isError) {
      // Agent errored — notify user urgently
      this.notifyRenderer('agent:run-complete', agentId, agent?.name || 'Agent', `Run failed (exit ${exitCode})`, 'error')
    } else if (isFirstRun && cleanOutput.length > 0) {
      // First run with output — baseline established
      this.notifyRenderer('agent:run-complete', agentId, agent?.name || 'Agent', 'Initial scan complete — baseline established', 'info')
    } else if (outputChanged) {
      // Output changed from last run — something new found
      const preview = cleanOutput.slice(-300).split('\n').slice(-3).join(' ').trim()
      this.notifyRenderer('agent:run-complete', agentId, agent?.name || 'Agent', preview, 'warning')
    }
    // If output is identical to last run — silent, nothing new to report
  }

  /**
   * Manually trigger a run for an agent (outside of schedule).
   */
  async runNow(agentId: string): Promise<void> {
    if (!getFeatureFlags(this.db).standaloneAgents || !this.pollInterval) return
    const agent = this.db.getAgent(agentId)
    if (!agent || !agent.mission) return
    if (this.runningAgents.has(agentId) || this.pty.isRunning(agentId)) return
    await this.runAgent(agent)
  }

  private notifyRenderer(channel: string, ...args: any[]): void {
    try {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send(channel, ...args)
      }
    } catch { /* window destroyed */ }
  }
}
