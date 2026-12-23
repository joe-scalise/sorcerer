import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeRunner, CodexRunner, OpenCodeRunner, envDefault } from '../provider-runners'

afterEach(() => {
  vi.unstubAllEnvs()
})

function unsetEnv(key: string): void {
  vi.stubEnv(key, '')
  delete process.env[key]
}

describe('envDefault', () => {
  it('returns the default only when the env var is undefined', () => {
    const key = 'SORCERER_TEST_ENV_DEFAULT'
    unsetEnv(key)
    expect(envDefault(key, '1')).toEqual({ [key]: '1' })

    vi.stubEnv(key, '0')
    expect(envDefault(key, '1')).toEqual({})

    vi.stubEnv(key, '')
    expect(envDefault(key, '1')).toEqual({})
  })
})

describe('ClaudeRunner', () => {
  it('disables auto-updater by default while preserving user overrides', () => {
    const runner = new ClaudeRunner()
    unsetEnv('DISABLE_AUTOUPDATER')
    expect(runner.getEnv('session-1')).toEqual({
      CLAUDE_CODE_TASK_LIST_ID: 'session-1',
      DISABLE_AUTOUPDATER: '1'
    })

    vi.stubEnv('DISABLE_AUTOUPDATER', '0')
    expect(runner.getEnv('session-1')).toEqual({
      CLAUDE_CODE_TASK_LIST_ID: 'session-1'
    })
  })
})

describe('OpenCodeRunner', () => {
  it('disables auto-update by default without touching OPENCODE_CONFIG_CONTENT', () => {
    const runner = new OpenCodeRunner()
    unsetEnv('OPENCODE_DISABLE_AUTOUPDATE')
    expect(runner.getEnv('session-1')).toEqual({
      OPENCODE_DISABLE_AUTOUPDATE: 'true'
    })

    vi.stubEnv('OPENCODE_DISABLE_AUTOUPDATE', 'false')
    expect(runner.getEnv('session-1')).toEqual({})
  })
})

describe('CodexRunner', () => {
  it('suppresses startup update checks with -c before mission and falls back when removed from help', () => {
    const runner = new CodexRunner()
    expect(runner.getEnv('session-1')).toEqual({})
    expect(runner.getArgs({ bypassPermissions: true, model: 'gpt-5', mission: 'Fix bug' })).toEqual([
      '-c',
      'check_for_update_on_startup=false',
      '--dangerously-bypass-approvals-and-sandbox',
      '--model',
      'gpt-5',
      'Fix bug'
    ])

    runner.observeHelp('Usage: codex --model <model> --color <mode>')
    expect(runner.getArgs({ model: 'gpt-5', mission: 'Fix bug' })).toEqual([
      '--model',
      'gpt-5',
      'Fix bug'
    ])

    runner.observeHelp('Usage: codex -c <key=value> --model <model>')
    expect(runner.getArgs({ mission: 'Fix bug' })).toEqual([
      '-c',
      'check_for_update_on_startup=false',
      'Fix bug'
    ])

    runner.observeHelp('Usage: codex --model <model>')
    expect(runner.getArgs({ mission: 'Fix bug' })).toEqual(['Fix bug'])

    runner.observeHelp('Usage: codex --config <key=value> --model <model>')
    expect(runner.getArgs({})).toEqual(['-c', 'check_for_update_on_startup=false'])
  })
})
