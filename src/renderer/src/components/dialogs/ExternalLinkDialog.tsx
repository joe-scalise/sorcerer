import { useEffect, useId, useRef, useState } from 'react'
import { useUIStore } from '../../stores/useUIStore'
import { useToastStore } from '../../stores/useToastStore'
import { useDialogFocus } from '../../hooks/useDialogFocus'
import { isSafeTerminalWebUrl, openExternalTerminalUrl } from '../../utils/terminalLinks'

function splitUrlParts(rawUrl: string): { origin: string; rest: string; host: string } {
  try {
    const parsed = new URL(rawUrl)
    const origin = parsed.origin
    const rest = rawUrl.startsWith(origin) ? rawUrl.slice(origin.length) : ''
    return { origin, rest, host: parsed.host }
  } catch {
    return { origin: '', rest: rawUrl, host: '' }
  }
}

export function ExternalLinkDialog() {
  const pendingExternalLink = useUIStore((s) => s.pendingExternalLink)
  const setConfirmExternalLinks = useUIStore((s) => s.setConfirmExternalLinks)
  const clearPendingExternalLink = useUIStore((s) => s.clearPendingExternalLink)
  const addToast = useToastStore((s) => s.addToast)

  const [dontAskAgain, setDontAskAgain] = useState(false)
  const [opening, setOpening] = useState(false)
  const overlayRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  const open = pendingExternalLink !== null

  useEffect(() => {
    setDontAskAgain(false)
    setOpening(false)
  }, [pendingExternalLink])

  const handleCancel = () => {
    if (opening) return
    clearPendingExternalLink()
  }

  const dialogRef = useDialogFocus(open, handleCancel)

  const handleConfirm = async () => {
    if (!pendingExternalLink || opening) return
    const targetUrl = pendingExternalLink
    const shouldSkipFuturePrompts = dontAskAgain

    if (!isSafeTerminalWebUrl(targetUrl)) {
      addToast('Blocked unsafe link URL. Only HTTP and HTTPS links can be opened.', 'error')
      clearPendingExternalLink()
      return
    }

    setOpening(true)
    try {
      await openExternalTerminalUrl(targetUrl)
      if (shouldSkipFuturePrompts) {
        setConfirmExternalLinks(false)
      }
    } catch (err) {
      addToast(
        err instanceof Error ? `Failed to open link: ${err.message}` : 'Failed to open link.',
        'error'
      )
    } finally {
      setOpening(false)
      clearPendingExternalLink()
    }
  }

  if (!open || !pendingExternalLink) return null

  const { origin, rest, host } = splitUrlParts(pendingExternalLink)

  return (
    <div
      className="dialog-overlay"
      ref={overlayRef}
      onClick={(e) => {
        if (e.target === overlayRef.current) handleCancel()
      }}
    >
      <div
        ref={dialogRef}
        id={`${titleId}-dialog`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="dialog external-link-dialog"
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' &&
            !e.shiftKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !(e.target instanceof HTMLButtonElement)
          ) {
            e.preventDefault()
            void handleConfirm()
          }
        }}
      >
        <div className="dialog-header">
          <h2 id={titleId} className="dialog-title">Open external link?</h2>
          <button
            type="button"
            className="dialog-close"
            onClick={handleCancel}
            disabled={opening}
            aria-label="Close Open external link?"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="dialog-body">
          <p className="external-link-dialog__intro">
            This link will open in your default browser{host ? <> at <strong className="external-link-dialog__host">{host}</strong></> : ''}.
          </p>

          <div className="external-link-dialog__url-box" role="region" aria-label="Destination URL">
            {origin ? (
              <>
                <span className="external-link-dialog__origin">{origin}</span>
                <span className="external-link-dialog__rest">{rest}</span>
              </>
            ) : (
              <span className="external-link-dialog__rest">{pendingExternalLink}</span>
            )}
          </div>

          <label className="external-link-dialog__checkbox">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
              disabled={opening}
            />
            <span>Don&apos;t ask me again</span>
          </label>

          <div className="dialog-actions">
            <button
              type="button"
              className="dialog-btn dialog-btn--secondary"
              onClick={handleCancel}
              disabled={opening}
            >
              Cancel
            </button>
            <button
              type="button"
              className="dialog-btn dialog-btn--primary"
              onClick={() => { void handleConfirm() }}
              disabled={opening}
              aria-busy={opening || undefined}
            >
              {opening && <span className="btn-spinner" aria-hidden="true" />}
              Open Link
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
