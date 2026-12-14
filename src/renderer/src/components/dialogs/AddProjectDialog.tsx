import { useRef, useState } from 'react'
import { Dialog, DialogField, DialogActions, DialogButton } from '../Dialog'
import { getApi, isElectron } from '../../api/client'
import { useUIStore } from '../../stores/useUIStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useToastStore } from '../../stores/useToastStore'
import { revealProject } from '../../utils/revealProject'

export function AddProjectDialog() {
  const { activeDialog, closeDialog } = useUIStore()
  const { projects, addProjectByPath } = useProjectStore()
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [pending, setPending] = useState<'browse' | 'add' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const folderName = path.trim().replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  const canSubmit = !!path.trim() && !pending

  const resetAndClose = () => {
    setName('')
    setPath('')
    setError(null)
    closeDialog()
  }

  const handleClose = () => {
    if (!pending) resetAndClose()
  }

  const handleBrowse = async () => {
    if (pending) return
    setPending('browse')
    setError(null)
    try {
      const selected = await getApi().system.pickPath({ mode: 'directory', title: 'Select a Project Folder' })
      if (selected) {
        setPath(selected)
        requestAnimationFrame(() => {
          const input = folderInput.current
          if (!input) return
          input.focus()
          input.setSelectionRange(selected.length, selected.length)
          input.scrollLeft = input.scrollWidth
        })
      }
    } catch {
      setError('Could not open the folder picker. Enter the folder path to continue.')
    } finally {
      setPending(null)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canSubmit) return
    setPending('add')
    setError(null)
    try {
      const project = await addProjectByPath(path.trim(), name.trim() || undefined)
      if (!project) {
        setError('Could not add this folder. Check that the path exists and you have access, then try again.')
        return
      }
      const existing = projects.some(item => item.id === project.id)
      revealProject(project)
      const message = existing ? project.name + ' is already in your workspace.' : 'Added ' + project.name + ' to your workspace.'
      useToastStore.getState().addToast(message, existing ? 'info' : 'success')
      resetAndClose()
    } catch {
      setError('Could not add this folder. Check that the path points to a folder you can access, then try again.')
    } finally {
      setPending(null)
    }
  }

  return (
    <Dialog open={activeDialog === 'add-project'} onClose={handleClose} title="Add Project">
      <form onSubmit={handleSubmit}>
        <fieldset disabled={!!pending} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <DialogField label="Project folder">
            <div className="dialog-path-row">
              <input
                ref={folderInput}
                aria-label="Project folder"
                title={path || undefined}
                className="dialog-input"
                type="text"
                placeholder={isElectron && getApi().system.platform === 'win32' ? 'C:\\Projects\\my-app' : '/path/to/project'}
                value={path}
                onChange={e => { setPath(e.target.value); setError(null) }}
                autoFocus
                required
              />
              {isElectron && <button type="button" className="dialog-browse-btn" onClick={handleBrowse}>
                Browse…
              </button>}
            </div>
            {!isElectron && <div className="dialog-hint">Enter the path on the computer running Sorcerer.</div>}
          </DialogField>
          <DialogField label="Project name (optional)">
            <input
              aria-label="Project name"
              className="dialog-input"
              type="text"
              placeholder={folderName || 'Folder name'}
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </DialogField>
          {error && <div className="dialog-error" role="alert">{error}</div>}
          <DialogActions>
            <DialogButton onClick={handleClose} disabled={!!pending}>Cancel</DialogButton>
            <DialogButton variant="primary" type="submit" loading={pending === 'add'} disabled={!canSubmit}>Add Project</DialogButton>
          </DialogActions>
        </fieldset>
      </form>
    </Dialog>
  )
}
