import os from 'os'
import path from 'path'
import fs from 'fs'
import { AntigravityRunner } from './antigravity-backend'
import { CopilotRunner } from './copilot-backend'
import type { ProviderSessionBackend } from './provider-session-backend'

export interface ProviderCapabilities {
  supportsMcpConfig: boolean
  supportsModelOverride: boolean
  supportsRemoteControl: boolean
  supportsSystemPrompt: boolean
}

export interface ProviderRunner {
  sessionBackend?: ProviderSessionBackend
  usesCliModelDefault?: boolean
  probeArgs?(): string[]
  observeHelp?(help: string): void
  id: string
  name: string
  apiKeyEnv: string | null
  capabilities: ProviderCapabilities
  fallbackModels: string[]
  resolveBinary(): string
  getArgs(data: {
    mission?: string
    systemPrompt?: string
    mcpConfig?: string
    bypassPermissions?: boolean
    hasHistory?: boolean
    model?: string
    skipUpdateChecks?: boolean
  }): string[]
  getEnv(id: string, options?: { skipUpdateChecks?: boolean }): Record<string, string>
}

export function envDefault(key: string, value: string): Record<string, string> {
  return process.env[key] === undefined ? { [key]: value } : {}
}

export function shouldSkipProviderUpdateChecks(
  getSetting: (key: string) => string | undefined,
  providerId: string
): boolean {
  return getSetting(`skipUpdateChecks.${providerId}`) !== 'false'
}

export class ClaudeRunner implements ProviderRunner {
  id = 'claude'
  name = 'Claude Code'
  apiKeyEnv = 'ANTHROPIC_API_KEY'
  capabilities: ProviderCapabilities = {
    supportsMcpConfig: true,
    supportsModelOverride: true,
    supportsRemoteControl: true,
    supportsSystemPrompt: true
  }
  fallbackModels: string[] = []

  private _binary: string | null = null

  resolveBinary(): string {
    if (this._binary) return this._binary

    const home = os.homedir()
    const candidates =
      os.platform() === 'win32'
        ? [
            path.join(home, '.local', 'bin', 'claude.exe'),
            path.join(home, 'AppData', 'Roaming', 'npm', 'claude.cmd'),
            path.join(home, 'AppData', 'Roaming', 'npm', 'claude')
          ]
        : [
            path.join(home, '.local', 'bin', 'claude'),
            '/usr/local/bin/claude',
            path.join(home, '.npm-global', 'bin', 'claude')
          ]

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this._binary = candidate
        return candidate
      }
    }

    this._binary = 'claude'
    return 'claude'
  }

  getArgs(data: {
    mission?: string
    systemPrompt?: string
    mcpConfig?: string
    bypassPermissions?: boolean
    hasHistory?: boolean
    model?: string
    skipUpdateChecks?: boolean
  }): string[] {
    const args: string[] = []
    if (data.bypassPermissions) args.push('--dangerously-skip-permissions')
    if (data.mcpConfig) args.push('--mcp-config', data.mcpConfig)
    if (data.systemPrompt) args.push('--append-system-prompt', data.systemPrompt)
    if (data.model) args.push('--model', data.model)

    // hasHistory: used by the orchestrator to --continue the last conversation,
    // then write the mission as input. For session flows, --resume/--session-id
    // are pushed directly by the caller — do not pass hasHistory there.
    if (data.hasHistory) {
      args.push('--continue')
    } else if (data.mission) {
      args.push('-p', data.mission)
    }

    return args
  }

  getEnv(id: string, options?: { skipUpdateChecks?: boolean }): Record<string, string> {
    return {
      CLAUDE_CODE_TASK_LIST_ID: id,
      ...(options?.skipUpdateChecks !== false ? envDefault('DISABLE_AUTOUPDATER', '1') : {})
    }
  }
}

export class CodexRunner implements ProviderRunner {
  id = 'codex'
  name = 'Codex CLI'
  apiKeyEnv = 'OPENAI_API_KEY'
  capabilities: ProviderCapabilities = {
    supportsMcpConfig: false,
    supportsModelOverride: true,
    supportsRemoteControl: false,
    supportsSystemPrompt: false
  }
  fallbackModels: string[] = []

  private _binary: string | null = null
  private supportsConfigFlag = true

  observeHelp(help: string): void {
    this.supportsConfigFlag = /--config\b|-c\b/.test(help)
  }

  resolveBinary(): string {
    if (this._binary) return this._binary

    const home = os.homedir()
    const candidates =
      os.platform() === 'win32'
        ? [
            path.join(home, '.local', 'bin', 'codex.exe'),
            path.join(home, 'AppData', 'Roaming', 'npm', 'codex.cmd'),
            path.join(home, 'AppData', 'Roaming', 'npm', 'codex')
          ]
        : [
            path.join(home, '.local', 'bin', 'codex'),
            '/usr/local/bin/codex',
            path.join(home, '.npm-global', 'bin', 'codex')
          ]

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this._binary = candidate
        return candidate
      }
    }

    this._binary = 'codex'
    return 'codex'
  }

  getArgs(data: {
    mission?: string
    systemPrompt?: string
    mcpConfig?: string
    bypassPermissions?: boolean
    hasHistory?: boolean
    model?: string
    skipUpdateChecks?: boolean
  }): string[] {
    const args: string[] = []
    if (data.skipUpdateChecks !== false && this.supportsConfigFlag) {
      args.push('-c', 'check_for_update_on_startup=false')
    }
    // Closest equivalent to Claude's --dangerously-skip-permissions:
    // skip approvals and disable sandboxing for unattended runs.
    if (data.bypassPermissions) args.push('--dangerously-bypass-approvals-and-sandbox')
    if (data.model) args.push('--model', data.model)

    // Codex CLI has no session resume — hasHistory is ignored
    if (data.mission) {
      args.push(data.mission)
    }

    return args
  }

  getEnv(_id: string, _options?: { skipUpdateChecks?: boolean }): Record<string, string> {
    return {}
  }
}

export class OpenCodeRunner implements ProviderRunner {
  id = 'opencode'
  usesCliModelDefault = true
  name = 'OpenCode'
  apiKeyEnv = null
  capabilities: ProviderCapabilities = {
    supportsMcpConfig: false,
    supportsModelOverride: true,
    supportsRemoteControl: false,
    supportsSystemPrompt: false
  }
  fallbackModels: string[] = []

  private _binary: string | null = null

  resolveBinary(): string {
    if (this._binary) return this._binary

    const home = os.homedir()
    const candidates =
      os.platform() === 'win32'
        ? [
            path.join(home, 'AppData', 'Roaming', 'npm', 'opencode.cmd'),
            path.join(home, 'AppData', 'Roaming', 'npm', 'opencode'),
            path.join(home, '.local', 'bin', 'opencode.exe')
          ]
        : [
            path.join(home, '.local', 'bin', 'opencode'),
            '/usr/local/bin/opencode',
            path.join(home, '.npm-global', 'bin', 'opencode')
          ]

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this._binary = candidate
        return candidate
      }
    }

    this._binary = 'opencode'
    return 'opencode'
  }

  getArgs(data: {
    mission?: string
    systemPrompt?: string
    mcpConfig?: string
    bypassPermissions?: boolean
    hasHistory?: boolean
    model?: string
    skipUpdateChecks?: boolean
  }): string[] {
    if (data.mission) {
      // Non-interactive: `opencode run [--model m] <message>`
      const args: string[] = ['run']
      if (data.model) args.push('--model', data.model)
      args.push(data.mission)
      return args
    }

    // Interactive TUI: `opencode [--model m]`
    const args: string[] = []
    if (data.model) args.push('--model', data.model)

    // OpenCode has no session resume flag — hasHistory, systemPrompt, mcpConfig
    // are managed via opencode's own project config, not CLI flags.

    return args
  }

  getEnv(_id: string, options?: { skipUpdateChecks?: boolean }): Record<string, string> {
    return {
      ...(options?.skipUpdateChecks !== false ? envDefault('OPENCODE_DISABLE_AUTOUPDATE', 'true') : {})
    }
  }
}

let runners: ProviderRunner[] | null = null

export const DEPRECATED_PROVIDER_IDS = new Set(['gemini'])

export function isDeprecatedProvider(id: string | null | undefined): boolean {
  return typeof id === 'string' && DEPRECATED_PROVIDER_IDS.has(id)
}

export function findProviderRunner(id: string): ProviderRunner | undefined {
  return getProviderRunners().find((r) => r.id === id)
}

export function requireProviderRunner(id: string): ProviderRunner {
  if (isDeprecatedProvider(id)) {
    throw new Error('Gemini CLI has been deprecated in Sorcerer. Create a new session with Antigravity CLI instead.')
  }
  const runner = findProviderRunner(id)
  if (!runner) {
    throw new Error(`Provider "${id}" is not supported in this version of Sorcerer.`)
  }
  return runner
}

export function getProviderRunner(id: string): ProviderRunner {
  return findProviderRunner(id) || getProviderRunners()[0]
}

export function getProviderRunners(): ProviderRunner[] {
  return (runners ??= [
    new ClaudeRunner(),
    new AntigravityRunner(),
    new CodexRunner(),
    new OpenCodeRunner(),
    new CopilotRunner()
  ])
}
