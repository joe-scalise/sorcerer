import { useEffect, useRef, useState } from 'react'
import type { WorkspaceCommand } from '../../../shared/session'
import { sameLocalPath } from '../../../shared/worktree-branch'
import { useSessionStore } from '../stores/useSessionStore'
import { useToastStore } from '../stores/useToastStore'
import type { Project, Session } from '../types'
import { removalMessage, removeSessionLabel, sessionCommand } from '../utils/sessionCleanup'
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
  const remove = terminal ? 'Close terminal' : removeSessionLabel
  const canAct = !attached || archived

  useEffect(() => {
    cancel.current?.focus({ preventScroll: true })
    panel.current?.scrollIntoView?.({ block: 'nearest' })
  }, [confirm])

  const commit = async (action: WorkspaceCommand['action']) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await useSessionStore.getState().manageSession(sessionCommand(action, session, project))
      const message = action === 'archive' ? 'Session moved to Archived.'
        : action === 'restore' ? 'Restored to Idle.' : terminal ? 'Terminal closed.' : 'Session removed from Sorcerer.'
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
      {confirm && <strong>{terminal ? 'Close' : 'Remove'} “{project.name} / {session.name}”{!terminal && ' from Sorcerer'}?</strong>}
      <p>{!canAct ? 'Close attached terminals before archiving or removing this session.'
        : confirm ? removalMessage(session, project)
          : archived ? 'Restore to Idle without starting the CLI. Removing this entry keeps your CLI history and files.'
            : 'Archive keeps this session and its Quick Notes in Sorcerer. Both actions leave CLI history and files intact.'}</p>
      {confirm && !terminal && !sameLocalPath(session.worktree_path, project.path) && <code>Worktree kept at {session.worktree_path}</code>}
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
          onClick={e => { if (e.detail < 2) void commit('remove') }}>
          <TrashIcon />{busy ? 'Removing…' : remove}
        </button>
        : <button className="workspace-action workspace-remove" key="ask" disabled={busy}
          onClick={() => { setError(''); setConfirm(true) }}>
          <TrashIcon />{removeSessionLabel}…
        </button>
      )}
    </div>
  </div>
}
