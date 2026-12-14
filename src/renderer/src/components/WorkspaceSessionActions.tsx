import { useEffect, useRef, useState } from 'react'
import type { WorkspaceCommand } from '../../../shared/session'
import { useSessionStore } from '../stores/useSessionStore'
import { useToastStore } from '../stores/useToastStore'
import type { Project, Session } from '../types'
import { deletionMessage } from '../utils/sessionCleanup'
import { ArchiveIcon, RestoreIcon, TrashIcon } from './icons'

export function WorkspaceSessionActions({ session, project, attached, close, onDone }: {
  session: Session
  project: Project
  attached: boolean
  close: () => void
  onDone: () => void
}) {
  const [confirm, setConfirm] = useState(session.type === 'quick-terminal')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const archived = session.status === 'archived'
  const terminal = session.type === 'quick-terminal'
  const remove = terminal ? 'Delete terminal' : 'Delete session'
  const canAct = !attached || archived

  useEffect(() => {
    cancel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView?.({ block: 'nearest' })
  }, [confirm])

  const commit = async (action: WorkspaceCommand['action']) => {
    if (busy) return
    const { id, name, status, project_id, worktree_path, branch, type, started_at, last_exited_at } = session
    setBusy(true)
    setError('')
    try {
      await useSessionStore.getState().manageSession({
        action, projectPath: project.path,
        target: { id, name, status, project_id, worktree_path, branch, type, started_at, last_exited_at }
      })
      const message = action === 'archive' ? 'Session moved to Archived.'
        : action === 'restore' ? 'Restored to Idle.' : terminal ? 'Terminal deleted.' : 'Session deleted.'
      useToastStore.getState().addToast(message, 'success')
      onDone()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not update this session.'
      setError(message)
      if (!cancel.current) useToastStore.getState().addToast(message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return <div ref={panel} className="workspace-manage" role="group" aria-label={'Manage ' + session.name}
    onKeyDown={event => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <div>
      {confirm && <strong>{remove} “{session.name}” in {project.name}?</strong>}
      <p>{!canAct ? 'Close attached terminals before archiving or deleting this session.'
        : confirm ? deletionMessage(session, project)
          : archived ? 'Restore to Idle without starting a process.'
            : 'Archive locally to keep the session, notes and files without committing or pushing.'}</p>
      {confirm && !terminal && session.worktree_path !== project.path && <code>{session.worktree_path}</code>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="workspace-manage-actions" data-confirm={confirm}>
      <button className="workspace-action" ref={cancel} disabled={busy} onClick={close}>Cancel</button>
      {canAct && !confirm && (
        <button className="workspace-action" disabled={busy} onClick={() => commit(archived ? 'restore' : 'archive')}>
          {archived ? <RestoreIcon /> : <ArchiveIcon />}{archived ? 'Restore' : 'Archive'}
        </button>
      )}
      {canAct && !attached && (confirm
        ? <button className="workspace-action workspace-remove" key="confirm" disabled={busy}
          onClick={e => { if (e.detail < 2) void commit('delete') }}>
          <TrashIcon />{busy ? 'Deleting…' : remove}
        </button>
        : <button className="workspace-action workspace-remove" key="ask" disabled={busy}
          onClick={() => { setError(''); setConfirm(true) }}>
          <TrashIcon />Delete…
        </button>
      )}
    </div>
  </div>
}
