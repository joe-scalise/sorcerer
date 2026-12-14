import { memo, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useResumeChecks } from '../stores/useResumeChecks'
import { searchWorkspace } from '../utils/workspaceSearch'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { getAllSessionIds, useUIStore } from '../stores/useUIStore'
import { activateSession } from '../utils/activateSession'
import type { Session } from '../types'
import { Dialog } from './Dialog'
import { AlertTriangleIcon, FolderPlusIcon, GitBranchIcon, PlusIcon, SearchIcon, SplitHorizontalIcon, TerminalIcon } from './icons'
import '../styles/workspace.css'

function reviewReason(s: Session, checks: ReturnType<typeof useResumeChecks.getState>) {
  if (s.status !== 'idle') return ''
  if (s.last_exit_code != null && s.last_exit_code !== 0) return 'Exit ' + s.last_exit_code
  if (s.resume_status === 'unsupported' || s.provider === 'gemini' || s.provider === 'opencode') return ''
  const check = checks[s.project_id]?.[s.id]
  const warning = check ? !check.canResume : s.resume_status === 'degraded'
  return warning ? 'Check resume' : ''
}

function eventTime(s: Session) {
  return (s.status === 'idle' && s.last_exited_at) || s.started_at || s.created_at || 0
}

const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const filters = ['All', 'Review', 'Running', 'Idle'] as const

function BranchMark() {
  return <svg className="workspace-mark" aria-hidden="true" viewBox="0 0 36 32" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M5 16h26M10 16c9 0 5-11 15-11h6M10 16c9 0 5 11 15 11h6" />
    <circle cx="4" cy="16" r="3" fill="currentColor" />
    {[5, 16, 27].map(y => <circle key={y} cx="31" cy={y} r="3" fill="var(--bg-root)" />)}
  </svg>
}

export const WorkspaceButton = memo(function WorkspaceButton() {
  const [open, setOpen] = useState(false)
  const checks = useResumeChecks()
  const review = useSessionStore(s => s.sessions.filter(item => !item.agentId && reviewReason(item, checks)).length)
  return <>
    <button className="workspace-trigger" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <BranchMark /> Workspace {review > 0 && <span>{review} to review</span>}
    </button>
    {open && createPortal(<Dialog open title="Workspace" onClose={() => setOpen(false)}>
      <WorkspaceOverview dismiss={() => setOpen(false)} />
    </Dialog>, document.body)}
  </>
})

export const WorkspaceOverview = memo(function WorkspaceOverview({ dismiss }: { dismiss?: () => void }) {
  const projects = useProjectStore(s => s.projects)
  const sessions = useSessionStore(s => s.sessions)
  const current = useSessionStore(s => s.activeSessionId)
  const checks = useResumeChecks()
  const [query, setQuery] = useState('')
  const openDialog = useUIStore(s => s.openDialog)
  const showQuickSwitch = useUIStore(s => s.sidebarCollapsed || s.sidebarHidden)
  const popped = useUIStore(s => s.poppedOutSessionIds)
  const split = useUIStore(s => s.splitRoot)
  const [filter, setFilter] = useState<typeof filters[number]>('All')
  const [project, setProject] = useState('')
  const [pair, setPair] = useState<string[] | null>(null)
  const projectNames = useMemo(() => new Map(projects.map(p => [p.id, p.name])), [projects])
  const inventory = useMemo(() => sessions
    .filter(s => !s.agentId && (s.status === 'active' || s.status === 'idle'))
    .sort((a, b) => Number(!!reviewReason(b, checks)) - Number(!!reviewReason(a, checks)) || eventTime(b) - eventTime(a)), [sessions, checks])
  const scope = projectNames.has(project) ? project : ''
  const matches = useMemo(() => query.trim()
    ? new Set(searchWorkspace(query, projects, inventory, []).filter(m => m.type === 'session').map(m => m.id))
    : null, [query, projects, inventory])
  const scoped = inventory.filter(s => (!scope || s.project_id === scope) && (!matches || matches.has(s.id)))
  const views = {
    All: scoped,
    Review: scoped.filter(s => reviewReason(s, checks)),
    Running: scoped.filter(s => s.status === 'active'),
    Idle: scoped.filter(s => s.status === 'idle')
  }
  const panels = new Set(split ? getAllSessionIds(split) : [])
  const selected = pair?.filter(id => !popped.has(id) && inventory.some(s => s.id === id)) ?? []
  const pairing = !split && pair !== null
  const canPair = !split && inventory.filter(s => !popped.has(s.id)).length >= 2
  const start = () => {
    dismiss?.()
    if (projects.length) openDialog('new-session', scope || undefined)
    else openDialog('add-project')
  }
  const openPair = () => {
    if (selected.length !== 2 || useUIStore.getState().splitRoot) return
    dismiss?.()
    useSessionStore.getState().setActiveSession(selected[0])
    useUIStore.getState().splitRight(selected[1])
  }

  if (!inventory.length) return <section className="workspace-start">
    <BranchMark />
    <h1>{projects.length ? 'Start a session' : 'Set up your workspace'}</h1>
    <p>{projects.length ? 'Choose a project and a provider, or bring an existing conversation into Sorcerer.' : 'Add a project folder to run coding sessions and compare their work side by side.'}</p>
    <div>
      <button className="workspace-action" onClick={start}>{projects.length ? <PlusIcon /> : <FolderPlusIcon />}{projects.length ? 'New session' : 'Add project'}</button>
      {projects.length > 0 && <button className="workspace-action" onClick={() => { dismiss?.(); openDialog('import-sessions') }}>Import sessions</button>}
    </div>
  </section>

  return <section aria-label="Project sessions" className="workspace">
    <div className="workspace-inner">
      {!dismiss && <header className="workspace-heading">
        <BranchMark /><h1>Workspace</h1>
        {showQuickSwitch && <button className="workspace-action" onClick={() => {
          useUIStore.getState().openSearch()
          document.querySelector<HTMLInputElement>('.search-input')?.focus()
        }}>Quick switch <kbd>Ctrl K</kbd></button>}
      </header>}
      <div className="workspace-controls">
        <select aria-label="Filter by project" value={scope} onChange={e => setProject(e.target.value)}>
          <option value="">All projects</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label className="workspace-filter">
          <SearchIcon />
          <input type="search" aria-label="Filter sessions" placeholder="Filter" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        {(canPair || pairing) && <button className="workspace-action" aria-pressed={pairing} onClick={() => setPair(pairing ? null : [])}>
          <SplitHorizontalIcon />{pairing ? 'Cancel' : 'Pair sessions'}
        </button>}
        {pairing
          ? <button className="workspace-action" disabled={selected.length !== 2} onClick={openPair}>Open split ({selected.length}/2)</button>
          : <button className="workspace-action" onClick={start}><PlusIcon />New session</button>}
      </div>
      {pairing && <div className="workspace-hint" role="status">
        {selected.length ? selected.map((id, i) => {
          const item = inventory.find(s => s.id === id)!
          const label = (i ? 'Right' : 'Left') + ' \u00b7 ' + (projectNames.get(item.project_id) || 'Project') + ' / ' + item.name
          return <button key={id} title={label} aria-label={'Remove ' + label} onClick={() => setPair(selected.filter(key => key !== id))}>&times; {label}</button>
        }) : 'Choose a left and right session. You can switch projects between picks.'}
      </div>}
      <div className="workspace-filters" role="group" aria-label="Session filters">
        {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
          {f}<span>{views[f].length}</span>
        </button>)}
      </div>
      <div className="workspace-rows" key={scope + filter + query}>
        {filter === 'Review' && views.Review.length > 0 && <p className="workspace-hint">Idle sessions with nonzero exits or known resume warnings. Open one to check recovery options.</p>}
        {views[filter].length === 0 && <p className="workspace-hint" role="status">
          {filter === 'Review' && !query ? 'No nonzero exits or known resume warnings.' : 'No sessions match this view.'}
        </p>}
        {views[filter].map(s => {
          const reason = reviewReason(s, checks)
          const projectName = projectNames.get(s.project_id) || 'Project'
          const running = s.status === 'active'
          const provider = s.type === 'quick-terminal' ? 'Terminal' : s.provider === 'opencode' ? 'OpenCode' : s.provider || 'Claude'
          const picked = selected.indexOf(s.id)
          const stamp = eventTime(s)
          const time = stamp ? dateLabel.format(stamp * 1000) : ''
          const location = popped.has(s.id) ? 'Popout' : panels.has(s.id) ? 'In split' : ''
          return <button key={s.id} className="workspace-row" data-state={reason ? 'review' : running ? 'running' : 'idle'}
            aria-current={s.id === current ? 'true' : undefined}
            title={[projectName, s.name, s.branch, provider, s.model, checks[s.project_id]?.[s.id]?.reason || s.resume_reason].filter(Boolean).join(' · ')}
            aria-pressed={pairing ? picked >= 0 : undefined}
            disabled={pairing && (popped.has(s.id) || (picked < 0 && selected.length >= 2))}
            onClick={() => {
              if (pairing) {
                setPair(picked < 0 ? [...selected, s.id] : selected.filter(id => id !== s.id))
              } else {
                dismiss?.()
                void activateSession(s.id)
              }
            }}>
            <span className="workspace-glyph">{pairing ? (picked < 0 ? '＋' : picked ? 'R' : 'L') : reason ? <AlertTriangleIcon /> : <TerminalIcon />}</span>
            <span className="workspace-name">
              <strong>{s.name}</strong>
              <span>{projectName}{s.branch && <><GitBranchIcon />{s.branch}</>}</span>
            </span>
            <span className="workspace-provider">{provider}<span>{s.model}</span></span>
            <span className="workspace-state">
              <strong>{reason || (running ? 'Running' : 'Idle')}</strong>
              <span>{location || time}</span>
            </span>
          </button>
        })}
      </div>
    </div>
  </section>
})
