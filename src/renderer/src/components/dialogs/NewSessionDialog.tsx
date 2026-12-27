import { useState, useEffect, useRef } from 'react'
import { Dialog, DialogField, DialogActions, DialogButton } from '../Dialog'
import { DialogSelect } from '../DialogSelect'
import { getApi } from '../../api/client'
import { useUIStore } from '../../stores/useUIStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSessionStore } from '../../stores/useSessionStore'
import { useProviders } from '../../hooks/useProviders'
import { resolveNewSessionProjectId } from '../../utils/newSessionDefaults'
import { revealProject } from '../../utils/revealProject'
import { focusTerminal } from '../TerminalView'
import { worktreeBranchName } from '../../../../shared/worktree-branch'

export function NewSessionDialog() {
  const { activeDialog, dialogTargetId, closeDialog } = useUIStore()
  const { projects } = useProjectStore()
  const { createSession } = useSessionStore()
  const { detectedProviders, defaultProvider, getProvider, loading: providersLoading } = useProviders()
  const [name, setName] = useState('')
  const [projectId, setProjectId] = useState('')
  const [useMainRepo, setUseMainRepo] = useState(false)
  const [bypassPermissions, setBypassPermissions] = useState(true)
  const [remoteControl, setRemoteControl] = useState(false)
  const [provider, setProvider] = useState('')
  const [modelOverride, setModel] = useState<string | null>(null)
  const [customModel, setCustomModel] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [gitError, setGitError] = useState<string | null>(null)
  const [gitInfo, setGitInfo] = useState<{ projectId: string; hasGit: boolean; hasCommits: boolean } | null>(null)
  const [mainRepoBranch, setMainRepoBranch] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const created = useRef<string | null>(null)

  // Wait for the closing dialog to release its focus trap and restore focus
  // before handing typing over to the terminal. Cancelling preserves the trigger.
  useEffect(() => () => {
    const id = created.current
    if (id) requestAnimationFrame(() => {
      if (!useUIStore.getState().activeDialog && useSessionStore.getState().activeSessionId === id) focusTerminal(id)
    })
  }, [])

  const open = activeDialog === 'new-session'
  const selectedProvider = getProvider(provider) || defaultProvider

  // A background provider refresh may complete while the dialog is open.
  // Follow its recommendation until the user makes a choice.
  const model = modelOverride ?? selectedProvider?.defaultModel ?? ''

  const groupId = dialogTargetId?.startsWith('group:') ? dialogTargetId.slice(6) : null
  const choices = groupId ? projects.filter(p => p.group_id === groupId) : projects
  const fixedProjectId = groupId ? null : dialogTargetId
  const project = choices.find(p => p.id === (fixedProjectId || projectId))
  const effectiveProjectId = project?.id || ''

  useEffect(() => {
    if (!open || providersLoading || provider || !defaultProvider) return
    setProvider(defaultProvider.id)
  }, [open, providersLoading, provider, defaultProvider])

  useEffect(() => {
    if (!open || !!dialogTargetId) return
    const defaultProjectId = resolveNewSessionProjectId()
    if (defaultProjectId) {
      setProjectId(defaultProjectId)
    }
  }, [open, dialogTargetId])

  useEffect(() => {
    let cancelled = false
    setGitInfo(null)
    setGitError(null)
    setMainRepoBranch(null)
    setUseMainRepo(false)
    if (!effectiveProjectId || !open) {
      return
    }
    getApi().project.checkGit(effectiveProjectId).then((info) => {
      if (!cancelled) setGitInfo({ projectId: effectiveProjectId, ...info })
    }).catch(() => {
      if (!cancelled) setGitError('Could not check this project’s Git status. Select the project again or reopen this dialog to retry.')
    })
    return () => { cancelled = true }
  }, [effectiveProjectId, open])

  const activeGitInfo = gitInfo?.projectId === effectiveProjectId ? gitInfo : null
  const isGitProject = Boolean(activeGitInfo?.hasGit && activeGitInfo?.hasCommits)

  useEffect(() => {
    let cancelled = false
    setMainRepoBranch(null)
    if (!open || !isGitProject || !useMainRepo || !project?.path) {
      return
    }
    getApi().project.gitStatus(project.path).then((status) => {
      if (cancelled) return
      const branch = status?.branch?.trim()
      if (branch && branch !== 'unknown') {
        setMainRepoBranch(branch)
      }
    }).catch(() => {
      // Keep the generic main-repository hint if branch lookup fails.
    })
    return () => { cancelled = true }
  }, [open, isGitProject, useMainRepo, effectiveProjectId, project?.path])

  const isEmptyGit = Boolean(activeGitInfo?.hasGit && !activeGitInfo?.hasCommits)
  const isCustomModel = customModel || (!!selectedProvider?.supportsModelOverride && !!model && !selectedProvider.models.includes(model))
  const canSubmit = !!project && !!activeGitInfo && !!name.trim() && !!selectedProvider && detectedProviders.length > 0 && !submitting
  const bypassHint =
    provider === 'claude'
      ? 'Claude Code passes --dangerously-skip-permissions and runs tools without asking.'
      : provider === 'antigravity'
        ? 'Antigravity CLI passes --dangerously-skip-permissions and auto-approves all tool permission requests.'
        : provider === 'codex'
          ? 'Codex CLI passes --dangerously-bypass-approvals-and-sandbox to skip approval prompts and sandbox restrictions.'
          : provider === 'copilot'
            ? 'GitHub Copilot CLI passes --allow-all to approve all tool actions without asking.'
            : provider === 'opencode'
              ? "OpenCode has no unattended CLI flag — tool permissions are managed in OpenCode's own config."
              : 'Automatically approves tool actions where supported by this provider.'

  const resetAndClose = () => {
    setName('')
    setProjectId('')
    setUseMainRepo(false)
    setBypassPermissions(true)
    setRemoteControl(false)
    setProvider('')
    setModel(null)
    setCustomModel(false)
    setError(null)
    setGitError(null)
    setGitInfo(null)
    setMainRepoBranch(null)
    closeDialog()
  }

  const handleClose = () => {
    if (!submitting) resetAndClose()
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit || !project) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await createSession(
        effectiveProjectId,
        name.trim(),
        !!isGitProject && useMainRepo,
        bypassPermissions,
        remoteControl,
        selectedProvider.id,
        selectedProvider.supportsModelOverride ? model.trim() : ''
      )
      if (!result?.session) {
        setError(result?.error || 'Failed to create session')
      } else {
        created.current = result.session.id
        revealProject(project, result.session.id)
        resetAndClose()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create session')
    } finally {
      setSubmitting(false)
    }
  }

  let hintText: React.ReactNode
  if (!activeGitInfo) {
    hintText = null
  } else if (!activeGitInfo.hasGit) {
    hintText = `${selectedProvider?.name || 'Agent'} will run directly in this folder.`
  } else if (isEmptyGit) {
    hintText = 'Git repository has no commits yet — will work directly in the project folder.'
  } else if (useMainRepo) {
    hintText = mainRepoBranch
      ? <>Will use main repository on <span className="dialog-hint-mono">{mainRepoBranch}</span>.</>
      : 'Will use current branch in main repository.'
  } else {
    const branch = worktreeBranchName(project?.path || '...', name.trim() || '...')
    hintText = <>Work in an isolated checkout on <span className="dialog-hint-mono">{branch}</span>.</>
  }

  return (
    <Dialog open={open} onClose={handleClose} title="New Session">
      <form onSubmit={handleSubmit}>
        <fieldset disabled={submitting} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <DialogField label="Project">
          {fixedProjectId ? (
            <div className="dialog-readonly">{project?.name || 'Unknown'}</div>
          ) : (
            <DialogSelect
              ariaLabel="Project"
              value={effectiveProjectId}
              onChange={setProjectId}
              options={[
                { value: '', label: 'Select a project...' },
                ...choices.map((p) => ({ value: p.id, label: p.name }))
              ]}
            />
          )}
        </DialogField>

        <div style={{ display: 'flex', gap: 12 }}>
          <DialogField label="AI Provider" style={{ flex: 1 }}>
            <DialogSelect
              value={provider}
              onChange={(nextValue) => {
                const nextProvider = getProvider(nextValue)
                setProvider(nextValue)
                setCustomModel(false)
                setModel(null)
                if (!nextProvider?.supportsRemoteControl) setRemoteControl(false)
              }}
              disabled={providersLoading || detectedProviders.length === 0}
              options={detectedProviders.map((providerOption) => ({
                value: providerOption.id,
                label: providerOption.name
              }))}
            />
          </DialogField>
          {selectedProvider?.supportsModelOverride && (
            <DialogField label="Model" style={{ flex: 1 }}>
              <DialogSelect
                value={isCustomModel ? '__custom__' : model}
                onChange={(nextValue) => {
                  if (nextValue === '__custom__') {
                    setCustomModel(true)
                    if (!isCustomModel) setModel('')
                    return
                  }
                  setCustomModel(false)
                  setModel(nextValue)
                }}
                options={[
                  ...(!selectedProvider.defaultModel ? [{ value: '', label: 'Automatic (CLI default)' }] : []),
                  ...selectedProvider.models.map((modelName) => ({
                    value: modelName,
                    label: modelName === 'auto' ? 'Auto' : modelName
                  })),
                  { value: '__custom__', label: 'Custom…' }
                ]}
              />
              {isCustomModel && (
                <input
                  className="dialog-input"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="Enter custom model"
                  aria-label="Custom model"
                  style={{ marginTop: 8 }}
                />
              )}
            </DialogField>
          )}
        </div>
        {selectedProvider?.usesFallbackModels && selectedProvider.supportsModelOverride && (
          <div className="dialog-hint" style={{ marginTop: 4 }}>
            Using bundled model suggestions. You can still enter any model manually.
          </div>
        )}
        {!providersLoading && detectedProviders.length === 0 && (
          <div className="dialog-hint" style={{ marginTop: 4 }}>
            No supported providers were detected. Install a supported CLI or refresh Providers in Settings.
          </div>
        )}

        <DialogField label="Session name">
          <input
            className="dialog-input"
            type="text"
            aria-label="Session name"
            placeholder="e.g. feature-auth, fix-bug-42"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            required
          />
        </DialogField>
        {isGitProject && (
          <label className="dialog-checkbox">
            <input
              type="checkbox"
              checked={useMainRepo}
              onChange={(e) => setUseMainRepo(e.target.checked)}
            />
            Work in main repository
          </label>
        )}
        <label className="dialog-checkbox">
          <input
            type="checkbox"
            checked={bypassPermissions}
            onChange={(e) => setBypassPermissions(e.target.checked)}
          />
          Unattended mode
        </label>
        {bypassPermissions && (
          <div className="dialog-hint" style={{ marginTop: 4 }}>
            {bypassHint}
          </div>
        )}
        {selectedProvider?.supportsRemoteControl && (
          <label className="dialog-checkbox">
            <input
              type="checkbox"
              checked={remoteControl}
              onChange={(e) => setRemoteControl(e.target.checked)}
            />
            Enable Session Remote Control
          </label>
        )}
        {hintText && <div className="dialog-hint">{hintText}</div>}
        {effectiveProjectId && !activeGitInfo && !gitError && <div className="dialog-hint" role="status">Checking project Git status...</div>}
        {gitError && <div className="dialog-error" role="alert">{gitError}</div>}
        {error && <div className="dialog-error" role="alert">{error}</div>}
        <DialogActions>
          <DialogButton onClick={handleClose} disabled={submitting}>Cancel</DialogButton>
          <DialogButton variant="primary" type="submit" loading={submitting} disabled={!canSubmit}>Create Session</DialogButton>
        </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}
