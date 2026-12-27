// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NewSessionDialog } from '../NewSessionDialog'
import { LandDialog } from '../LandDialog'
import { AddProjectDialog } from '../AddProjectDialog'

const mocks = vi.hoisted(() => ({
  ui: { activeDialog: 'new-session', dialogTargetId: 'a', dialogClosing: false, closeDialog: vi.fn() },
  checkGit: vi.fn(),
  gitStatus: vi.fn(),
  divergence: vi.fn(),
  createSession: vi.fn(),
  landOnMain: vi.fn(),
  desktop: true,
  pickPath: vi.fn(),
  revealProject: vi.fn(),
  addToast: vi.fn(),
  addProjectByPath: vi.fn(),
  provider: { id: 'claude', name: 'Claude', apiKeyEnv: 'ANTHROPIC_API_KEY', models: ['sonnet'], supportsModelOverride: true, defaultModel: 'sonnet' }
}))

vi.mock('../../../stores/useUIStore', () => ({
  useUIStore: (selector?: (state: typeof mocks.ui) => unknown) => selector ? selector(mocks.ui) : mocks.ui
}))
vi.mock('../../../stores/useProjectStore', () => ({
  useProjectStore: () => ({ projects: [{ id: 'a', name: 'Alpha', path: 'C:\\Repos\\Real Folder\\' }, { id: 'b', name: 'Beta', path: '/beta' }], addProjectByPath: mocks.addProjectByPath })
}))
vi.mock('../../../stores/useSessionStore', () => ({
  useSessionStore: () => ({ sessions: [{ id: 'a', name: 'Feature' }], createSession: mocks.createSession, landOnMain: mocks.landOnMain })
}))
vi.mock('../../../api/client', () => ({
  get isElectron() { return mocks.desktop },
  getApi: () => ({ system: { platform: 'win32', pickPath: mocks.pickPath }, project: { checkGit: mocks.checkGit, gitStatus: mocks.gitStatus }, session: { divergence: mocks.divergence } })
}))
vi.mock('../../../utils/revealProject', () => ({ revealProject: mocks.revealProject }))
vi.mock('../../../stores/useToastStore', () => ({ useToastStore: { getState: () => ({ addToast: mocks.addToast }) } }))
vi.mock('../../../hooks/useProviders', () => ({
  useProviders: () => ({ detectedProviders: [mocks.provider], defaultProvider: mocks.provider, getProvider: () => mocks.provider, loading: false })
}))
vi.mock('../../../utils/newSessionDefaults', () => ({ resolveNewSessionProjectId: () => 'a' }))

let host: HTMLDivElement
let root: Root

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise })
  return { promise, resolve, reject }
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.clearAllMocks()
  mocks.ui.activeDialog = 'new-session'
  mocks.desktop = true
  mocks.ui.dialogTargetId = 'a'
  mocks.checkGit.mockResolvedValue({ hasGit: true, hasCommits: true })
  mocks.gitStatus.mockResolvedValue({ branch: 'main' })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('creation and landing workflows', () => {
  it('previews the actual branch for a custom project label and submits the readable session name', async () => {
    mocks.createSession.mockResolvedValueOnce({ session: null, error: 'Test' })
    await act(async () => root.render(<NewSessionDialog />))
    const input = host.querySelector<HTMLInputElement>('[aria-label="Session name"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  Review auth  ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('.dialog-readonly')?.textContent).toBe('Alpha')
    expect(host.querySelector('.dialog-hint-mono')?.textContent).toBe('Real-Folder/Review-auth')
    expect(host.textContent).not.toContain('Requires ANTHROPIC_API_KEY')
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(mocks.createSession.mock.calls[0].slice(0, 3)).toEqual(['a', 'Review auth', false])
  })

  it('shows the checked-out branch when working in the main repository and falls back when unavailable', async () => {
    const pending = deferred<{ branch: string } | null>()
    mocks.gitStatus.mockReturnValueOnce(pending.promise)
    await act(async () => root.render(<NewSessionDialog />))
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => checkbox.click())
    expect(mocks.gitStatus).toHaveBeenCalledWith('C:\\Repos\\Real Folder\\')
    expect(host.textContent).toContain('Will use current branch in main repository.')

    await act(async () => pending.resolve({ branch: 'codex/onboarding-pilot-2026-11-14' }))
    expect(host.textContent).toContain('Will use main repository on codex/onboarding-pilot-2026-11-14.')
    expect(host.querySelector('.dialog-hint-mono')?.textContent).toBe('codex/onboarding-pilot-2026-11-14')

    await act(async () => checkbox.click())
    mocks.gitStatus.mockRejectedValueOnce(new Error('git failed'))
    await act(async () => checkbox.click())
    expect(host.textContent).toContain('Will use current branch in main repository.')

    await act(async () => checkbox.click())
    mocks.gitStatus.mockResolvedValueOnce({ branch: 'unknown' })
    await act(async () => checkbox.click())
    expect(host.textContent).toContain('Will use current branch in main repository.')
  })

  it('discards stale main-repo branch lookups when switching projects', async () => {
    const first = deferred<{ branch: string } | null>()
    const second = deferred<{ branch: string } | null>()
    mocks.gitStatus.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await act(async () => root.render(<NewSessionDialog />))
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    mocks.ui.dialogTargetId = 'b'
    await act(async () => root.render(<NewSessionDialog />))
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () => second.resolve({ branch: 'feature/beta' }))
    await act(async () => first.resolve({ branch: 'codex/stale-alpha' }))
    expect(host.textContent).toContain('Will use main repository on feature/beta.')
    expect(host.textContent).not.toContain('codex/stale-alpha')
  })

  it('discards stale Git results when switching projects', async () => {
    const first = deferred<{ hasGit: boolean; hasCommits: boolean }>()
    const second = deferred<{ hasGit: boolean; hasCommits: boolean }>()
    mocks.checkGit.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await act(async () => root.render(<NewSessionDialog />))
    mocks.ui.dialogTargetId = 'b'
    await act(async () => root.render(<NewSessionDialog />))
    await act(async () => second.resolve({ hasGit: false, hasCommits: false }))
    await act(async () => first.resolve({ hasGit: true, hasCommits: true }))
    expect(host.textContent).toContain('will run directly in this folder')
    expect(host.textContent).not.toContain('Work in main repository')
  })

  it('shows Git lookup errors and keeps creation disabled', async () => {
    mocks.checkGit.mockRejectedValueOnce(new Error('Unavailable'))
    await act(async () => root.render(<NewSessionDialog />))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not check')
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
  })

  it('follows refreshed recommendations until the user picks a model', async () => {
    const initial = { ...mocks.provider }
    try {
      await act(async () => root.render(<NewSessionDialog />))
      const picker = () => host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="listbox"]')[1]
      expect(picker().textContent).toContain('sonnet')
      Object.assign(mocks.provider, { models: ['opus', 'sonnet'], defaultModel: 'opus' })
      await act(async () => root.render(<NewSessionDialog />))
      expect(picker().textContent).toContain('opus')
      await act(async () => picker().click())
      const choice = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(button => button.textContent === 'sonnet')!
      await act(async () => choice.click())
      Object.assign(mocks.provider, { models: ['new', 'opus', 'sonnet'], defaultModel: 'new' })
      await act(async () => root.render(<NewSessionDialog />))
      expect(picker().textContent).toContain('sonnet')
    } finally {
      Object.assign(mocks.provider, initial)
    }
  })

  it.each([
    { id: 'claude', name: 'Claude Code', expected: '--dangerously-skip-permissions' },
    { id: 'antigravity', name: 'Antigravity CLI', expected: '--dangerously-skip-permissions' },
    { id: 'codex', name: 'Codex CLI', expected: '--dangerously-bypass-approvals-and-sandbox' },
    { id: 'copilot', name: 'GitHub Copilot CLI', expected: '--allow-all' },
    { id: 'opencode', name: 'OpenCode', expected: 'no unattended CLI flag' }
  ])('shows accurate unattended mode hint for $id', async ({ id, name, expected }) => {
    const initial = { ...mocks.provider }
    try {
      Object.assign(mocks.provider, { id, name })
      await act(async () => root.render(<NewSessionDialog />))
      expect(host.textContent).toContain(expected)
      if (id === 'opencode') {
        expect(host.textContent).toContain("OpenCode's own config")
      }
    } finally {
      Object.assign(mocks.provider, initial)
    }
  })

  it('keeps the custom model editor visible when its text matches a suggestion', async () => {
    await act(async () => root.render(<NewSessionDialog />))
    await act(async () => host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="listbox"]')[1].click())
    const customOption = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((button) => button.textContent === 'Custom…')!
    await act(async () => customOption.click())
    const input = host.querySelector<HTMLInputElement>('[aria-label="Custom model"]')!
    expect(input).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'sonnet')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('[aria-label="Custom model"]')).toBe(input)
    expect(input.value).toBe('sonnet')
  })

  it('reports an unsuccessful project add without closing the form', async () => {
    mocks.ui.activeDialog = 'add-project'
    mocks.addProjectByPath.mockResolvedValueOnce(null)
    await act(async () => root.render(<AddProjectDialog />))
    const input = host.querySelector<HTMLInputElement>('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'C:\\missing')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not add this folder')
    expect(mocks.ui.closeDialog).not.toHaveBeenCalled()
  })

  it('keeps browsing separate from adding, and selects the existing project without renaming it', async () => {
    mocks.ui.activeDialog = 'add-project'
    mocks.pickPath.mockResolvedValueOnce('/work/alpha/')
    const existing = { id: 'a', name: 'Alpha', path: '/work/alpha' }
    mocks.addProjectByPath.mockResolvedValueOnce(existing)
    await act(async () => root.render(<AddProjectDialog />))
    await act(async () => host.querySelector<HTMLButtonElement>('.dialog-browse-btn')!.click())
    expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('/work/alpha/')
    expect(host.querySelector<HTMLInputElement>('[aria-label="Project name"]')!.placeholder).toBe('alpha')
    expect(mocks.addProjectByPath).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLButtonElement>('[type=submit]')!.click())
    expect(mocks.addProjectByPath).toHaveBeenCalledExactlyOnceWith('/work/alpha/', undefined)
    expect(mocks.revealProject).toHaveBeenCalledWith(existing)
    expect(mocks.addToast).toHaveBeenCalledWith(expect.stringContaining('already'), 'info')
    expect(mocks.ui.closeDialog).toHaveBeenCalledOnce()
  })

  it('distinguishes picker errors from cancellation and keeps the path editable', async () => {
    mocks.ui.activeDialog = 'add-project'
    mocks.pickPath.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Picker failed'))
    await act(async () => root.render(<AddProjectDialog />))
    const browse = host.querySelector<HTMLButtonElement>('.dialog-browse-btn')!
    await act(async () => browse.click())
    expect(host.querySelector('[role=alert]')).toBeNull()
    await act(async () => browse.click())
    expect(host.querySelector('[role=alert]')?.textContent).toContain('folder picker')
    expect(host.querySelector('fieldset')!.disabled).toBe(false)
    expect(mocks.addProjectByPath).not.toHaveBeenCalled()
    expect(mocks.ui.closeDialog).not.toHaveBeenCalled()
  })

  it('asks remote clients for a host folder and allows retry after a failed add', async () => {
    mocks.ui.activeDialog = 'add-project'
    mocks.desktop = false
    mocks.addProjectByPath.mockRejectedValueOnce(new Error('not a folder')).mockResolvedValueOnce({ id: 'c', name: 'Gamma' })
    await act(async () => root.render(<AddProjectDialog />))
    expect(host.querySelector('.dialog-browse-btn')).toBeNull()
    expect(host.textContent).toContain('computer running Sorcerer')
    const input = host.querySelector<HTMLInputElement>('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' /work/gamma ')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const submit = host.querySelector<HTMLButtonElement>('[type=submit]')!
    await act(async () => submit.click())
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Could not add this folder')
    expect(mocks.ui.closeDialog).not.toHaveBeenCalled()
    await act(async () => submit.click())
    expect(mocks.addProjectByPath).toHaveBeenCalledWith('/work/gamma', undefined)
    expect(mocks.revealProject).toHaveBeenCalledWith({ id: 'c', name: 'Gamma' })
    expect(mocks.ui.closeDialog).toHaveBeenCalledOnce()
  })

  it.each(['missing', 'rejected'])('never reports a healthy branch for a %s divergence response', async (kind) => {
    mocks.ui.activeDialog = 'land-session'
    if (kind === 'missing') mocks.divergence.mockResolvedValueOnce(null)
    else mocks.divergence.mockRejectedValueOnce(new Error('Git unavailable'))
    await act(async () => root.render(<LandDialog />))
    expect(host.textContent).not.toContain('Branch is up to date')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not check branch health')
    expect(Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Land')?.disabled).toBe(true)
    expect(mocks.landOnMain).not.toHaveBeenCalled()
  })

  it('shows a partial push result without offering a retry of the merge', async () => {
    mocks.ui.activeDialog = 'land-session'
    mocks.divergence.mockResolvedValueOnce({ behind: 0, ahead: 1 })
    mocks.landOnMain.mockResolvedValueOnce({ warning: 'Landed locally, but the push failed.' })
    await act(async () => root.render(<LandDialog />))
    await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Land')!.click())
    expect(host.textContent).toContain('Landed locally, but the push failed')
    expect(host.textContent).toContain('session and workspace were kept')
    expect(Array.from(host.querySelectorAll('button')).some((button) => button.textContent === 'Retry')).toBe(false)
  })

  it('keeps project browsing open while the operation is in progress', async () => {
    mocks.ui.activeDialog = 'add-project'
    const pending = deferred<null>()
    mocks.pickPath.mockReturnValueOnce(pending.promise)
    await act(async () => root.render(<AddProjectDialog />))
    await act(async () => host.querySelector<HTMLButtonElement>('.dialog-browse-btn')?.click())
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(mocks.ui.closeDialog).not.toHaveBeenCalled()
    await act(async () => pending.resolve(null))
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(mocks.ui.closeDialog).toHaveBeenCalledOnce()
  })
})
