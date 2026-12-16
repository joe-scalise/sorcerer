import { useRef, useState } from 'react'
import { useSessionHistory, VISIT_LIMIT } from '../stores/useSessionHistory'
import { buildHistory, type HistoryRow } from '../utils/sessionHistory'
import type { Project, Session } from '../types'
import { GitBranchIcon, TrashIcon } from './icons'
import '../styles/workspaceHistory.css'

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const laneX = (lane: number) => 9 + lane * 15

export function formatSessionProvider(session: Pick<Session, 'type' | 'provider'>): string {
  if (session.type === 'quick-terminal') return 'Terminal'
  switch (session.provider) {
    case 'antigravity':
      return 'Antigravity CLI'
    case 'opencode':
      return 'OpenCode'
    case 'copilot':
      return 'Copilot'
    case 'gemini':
      return 'Gemini CLI (Deprecated)'
    default:
      return session.provider || 'Claude'
  }
}

function returnLabel(row: HistoryRow) {
  const count = row.returnedAfter + (row.returnedAfter === 1 ? ' other session' : ' other sessions')
  const minutes = Math.floor(row.awayMs / 60000)
  if (!minutes) return 'Returned after ' + count
  const duration = minutes < 60 ? minutes + 'm' : minutes < 1440
    ? Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
    : Math.floor(minutes / 1440) + 'd'
  return 'Back after ' + duration + ' · ' + count
}

function VisitGraph({ rows, index }: { rows: HistoryRow[]; index: number }) {
  const row = rows[index]
  const next = rows[index + 1]
  const x = laneX(row.lane)
  const end = next && laneX(next.lane)
  return <svg className="history-graph" viewBox="0 0 63 72" preserveAspectRatio="none" aria-hidden="true" fill="none" strokeWidth={2}>
    {row.through.map(lane => <path key={lane} data-lane={lane} className="history-thread"
      d={`M${laneX(lane)} 0V72`} />)}
    {row.continues && !next?.skipped && <path data-lane={row.lane} className="history-thread" d={`M${x} 36V72`} />}
    {index > 0 && <path data-lane={row.lane} strokeDasharray={row.skipped ? '3 4' : undefined} d={`M${x} 0V36`} />}
    {next && <path data-lane={next.lane} strokeDasharray={next.skipped || row.skipped ? '3 4' : undefined}
      d={`M${x} 36C${x} 55 ${end} 53 ${end} 72`} />}
    {!row.skipped && <g data-lane={row.lane}>
      <circle cx={x} cy={36} r={5} fill="var(--bg-root)" />
      {(row.returnedAfter > 0 || index === 0) && <circle cx={x} cy={36} r={2} fill="currentColor" stroke="none" />}
    </g>}
  </svg>
}

interface HistoryProps {
  inventory: Session[]
  projects: Map<string, Project>
  matches: (session: Session) => boolean
  open: (session: Session) => void
  clearFilters: () => void
  status: (session: Session) => { historyLabel: string; review: boolean; currentBranch?: string; hint?: string | null }
}

export function WorkspaceHistory({ inventory, projects, matches, open, clearFilters, status }: HistoryProps) {
  const { visits, recording, setRecording, clear, storageFailed } = useSessionHistory()
  const [confirming, setConfirming] = useState(false)
  const pauseButton = useRef<HTMLButtonElement>(null)
  const clearButton = useRef<HTMLButtonElement>(null)
  const rows = buildHistory(visits, inventory, matches)
  const availableIds = !rows.length && visits.length ? new Set(inventory.map(s => s.id)) : null
  const filteredOut = availableIds && visits.some(v => availableIds.has(v.id))
  const pauseLabel = recording ? 'Pause history' : 'Resume history'
  const cancel = () => {
    setConfirming(false)
    requestAnimationFrame(() => clearButton.current?.focus())
  }

  return <section className="workspace-history" aria-label="Session history">
    {confirming ? <div role="group" aria-label="Confirm clearing history" className="history-tools" onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); cancel() }
    }}>
      <span>Clear all visits on this device? Sessions and notes stay intact.</span>
      <button className="workspace-action" autoFocus onClick={cancel}>Cancel</button>
      <button className="workspace-action history-confirm" onClick={() => {
        clear()
        setConfirming(false)
        requestAnimationFrame(() => pauseButton.current?.focus())
      }}>Clear visits</button>
    </div> : <div className="history-tools">
      <span>{recording ? 'Recent switches · Newest first' : 'History paused'}</span>
      <button ref={pauseButton} className="workspace-action" aria-label={pauseLabel} title={pauseLabel}
        onClick={() => setRecording(!recording)}>{recording ? 'Pause' : 'Resume'}</button>
      <button ref={clearButton} className="workspace-action" aria-label="Clear history" title="Clear history"
        disabled={!visits.length} onClick={() => setConfirming(true)}><TrashIcon /></button>
    </div>}
    {storageFailed && <p role="alert" className="workspace-hint">Couldn’t save history changes on this device.</p>}
    {rows.length ? <ol className="history-list">
      {rows.map((row, i) => {
        const graph = <VisitGraph rows={rows} index={i} />
        const session = row.session
        if (!session) return <li className="history-gap" key={i}>{graph}
          <span>{row.skipped} other {row.skipped === 1 ? 'visit' : 'visits'} hidden by filters</span>
          <button className="workspace-action" onClick={clearFilters}>Show all</button>
        </li>
        const project = projects.get(session.project_id)?.name || 'Project'
        const provider = formatSessionProvider(session)
        const stamp = new Date(row.at)
        const returned = row.returnedAfter ? returnLabel(row) : ''
        const { historyLabel, review, currentBranch, hint } = status(session)
        return <li key={i}>
          <button className="history-visit" data-review={review} onClick={() => open(session)}
            title={[fullTime.format(stamp), session.name, project, session.branch, provider, returned, hint].filter(Boolean).join(' · ')}>
            <time dateTime={stamp.toISOString()}>{time.format(stamp)}<span>{date.format(stamp)}</span></time>
            {graph}
            <span className="history-label">
              <strong>{session.name}</strong>
              <span className={currentBranch ? 'history-branch-change' : undefined}>
                <span>{project}</span>
                {session.branch && <span><GitBranchIcon />{session.branch}{currentBranch && ' → ' + currentBranch}</span>}
                <span className="history-provider"> · {provider}</span>
              </span>
              {returned && <span className="history-return">{returned}</span>}
            </span>
            <span className="history-status">{historyLabel}</span>
          </button>
        </li>
      })}
    </ol> : <div className="history-empty">
      {filteredOut ? <>No visits match this view. <button className="workspace-action" onClick={clearFilters}>Clear filters</button></>
        : visits.length ? 'No visits to running or idle sessions. Restore an archived session to see its visits.'
        : recording ? 'Switch between project sessions to see the path you took and return to earlier work.'
          : 'Resume history to see future session switches here.'}
    </div>}
    <p className="history-note">Last {VISIT_LIMIT} visits on this device.<span> Select a visit to open the session as it is now.</span></p>
  </section>
}
