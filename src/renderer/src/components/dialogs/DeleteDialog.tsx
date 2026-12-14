import { useState } from 'react'
import { Dialog, DialogActions, DialogButton } from '../Dialog'
import { useUIStore } from '../../stores/useUIStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { detachSessions, useSessionStore } from '../../stores/useSessionStore'
import { deletionMessage } from '../../utils/sessionCleanup'

export function DeleteDialog() {
  const { activeDialog, dialogTargetId, closeDialog } = useUIStore()
  const { projects, removeProject } = useProjectStore()
  const { sessions, deleteSession } = useSessionStore()
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const open = activeDialog === 'delete-session'

  const project = projects.find(p => p.id === dialogTargetId)
  const session = project ? undefined : sessions.find(s => s.id === dialogTargetId)
  const owner = session && projects.find(p => p.id === session.project_id)
  const targetName = project?.name ?? session?.name ?? 'this item'
  const targetType = project ? 'project' : 'session'

  const handleConfirm = async () => {
    if (!dialogTargetId || deleting) return
    setDeleting(true)
    setError(null)
    try {
      if (project) {
        const ids = new Set(sessions.filter(s => s.project_id === dialogTargetId).map(s => s.id))
        const { poppedOutSessionIds } = useUIStore.getState()
        if ([...ids].some(id => poppedOutSessionIds.has(id) || poppedOutSessionIds.has('quicknotes:session:' + id))) {
          throw new Error('Close this project’s separate windows before removing it.')
        }
        await removeProject(dialogTargetId)
        detachSessions(ids)
      } else if (session) {
        await deleteSession(dialogTargetId)
      }
      closeDialog()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete this item. Please try again.')
    } finally {
      setDeleting(false)
    }
  }

  const handleClose = () => {
    if (!deleting) {
      setError(null)
      closeDialog()
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title={`Delete ${targetType}`} variant="danger">
      <div className="dialog-confirm-body">
        <div className="dialog-confirm-icon dialog-confirm-icon--danger">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </div>
        <p className="dialog-confirm-text">
          Are you sure you want to delete <strong>{targetName}</strong>?
        </p>
        <p className="dialog-confirm-subtext">
          {project ? 'This removes the project and its sessions from Sorcerer. Files and worktrees stay on disk. Save your changes first. Sorcerer won’t commit or push them.'
            : session && owner ? deletionMessage(session, owner) : 'This session is no longer available.'}
        </p>
        {error && <div className="dialog-error" role="alert">{error}</div>}
      </div>
      <DialogActions>
        <DialogButton onClick={handleClose} disabled={deleting}>Cancel</DialogButton>
        <DialogButton variant="danger" onClick={handleConfirm} disabled={!project && !owner} loading={deleting}>Delete</DialogButton>
      </DialogActions>
    </Dialog>
  )
}
