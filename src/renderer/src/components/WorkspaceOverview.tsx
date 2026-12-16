import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useResumeChecks } from '../stores/useResumeChecks'
import { groupSessionStatus, useGroupResumeChecks } from '../hooks/useGroupResumeChecks'
import { searchWorkspace } from '../utils/workspaceSearch'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useSessionHistory } from '../stores/useSessionHistory'
import { getAllSessionIds, useUIStore } from '../stores/useUIStore'
import { activateSession } from '../utils/activateSession'
import type { Session } from '../types'
import { sameWorkspaceTarget } from '../../../shared/session'
import { Dialog } from './Dialog'
import { WorkspaceSessionActions } from './WorkspaceSessionActions'
import { WorkspaceHistory, formatSessionProvider } from './WorkspaceHistory'
import { AlertTriangleIcon, ArchiveIcon, ClockIcon, MoreHorizontalIcon, FolderPlusIcon, GitBranchIcon, PlusIcon, SearchIcon, SplitHorizontalIcon, TerminalIcon, WorkspaceIcon } from './icons'
import '../styles/workspace.css'

function reviewReason(s: Session, checks: ReturnType<typeof useResumeChecks.getState>) {
  if (s.status !== 'idle') return ''
  if (s.last_exit_code != null && s.last_exit_code !== 0) return 'Exit ' + s.last_exit_code
  const check = checks[s.project_id]?.[s.id]
  if (check?.deprecated || s.provider === 'gemini') return ''
  const warning = check ? !check.canResume && !check.restartOnly : s.resume_status === 'degraded'
  return warning ? 'Check resume' : ''
}

function eventTime(s: Session) {
  return (s.status === 'archived' && s.archived_at) || (s.status === 'idle' && s.last_exited_at) || s.started_at || s.created_at || 0
}

const dateLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const filters = ['All', 'Review', 'Running', 'Idle', 'Archived'] as const

export const WorkspaceButton = memo(function WorkspaceButton() {
  const target = useUIStore(s => s.workspaceTarget)
  const close = useUIStore(s => s.closeWorkspace)
  const checks = useResumeChecks()
  const review = useSessionStore(s => s.sessions.filter(item => !item.agentId && reviewReason(item, checks)).length)
  return <>
    <button className="workspace-trigger" aria-haspopup="dialog" onClick={() => useUIStore.getState().openWorkspace()}>
      <WorkspaceIcon className="workspace-mark" aria-hidden="true" /> Workspace {review > 0 && <span>{review} to review</span>}
    </button>
    {target && createPortal(<Dialog open title="Workspace" onClose={close}>
      <WorkspaceOverview dismiss={close} />
    </Dialog>, document.body)}
  </>
})

export const WorkspaceOverview = memo(function WorkspaceOverview({ dismiss, onClose }: {
  dismiss?: () => void
  onClose?: () => void
}) {
  const close = onClose && <button type="button" className="dialog-close workspace-close"
    aria-label="Close Workspace" title="Close Workspace" onClick={onClose}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  </button>
  const projects = useProjectStore(s => s.projects)
  const groups = useProjectStore(s => s.groups)
  const target = useUIStore(s => s.workspaceTarget)
  const sessions = useSessionStore(s => s.sessions)
  const current = useSessionStore(s => s.activeSessionId)
  const checks = useResumeChecks()
  const [query, setQuery] = useState('')
  const openDialog = useUIStore(s => s.openDialog)
  const showQuickSwitch = useUIStore(s => s.sidebarCollapsed || s.sidebarHidden)
  const popped = useUIStore(s => s.poppedOutSessionIds)
  const split = useUIStore(s => s.splitRoot)
  const [view, setView] = useState<typeof filters[number] | 'History'>('All')
  const [managed, setManaged] = useState<Session | null>(null)
  const pending = useSessionStore(s => s.pendingActions)
  const filterBar = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const closeActions = () => {
    setManaged(null)
    trigger.current?.focus()
  }
  const scopePicker = useRef<HTMLSelectElement>(null)
  const [selection, setScope] = useState(() => target?.groupId ? 'group:' + target.groupId : '')
  const [pair, setPair] = useState<string[] | null>(null)
  // When the overview is already on screen, consume the request in place.
  // The titlebar dialog instead owns it until it closes.
  useLayoutEffect(() => {
    if (!target || dismiss) return
    setScope(target.groupId ? 'group:' + target.groupId : '')
    setQuery('')
    setManaged(null)
    setPair(null)
    setView('All')
    useUIStore.getState().closeWorkspace()
    scopePicker.current?.focus()
  }, [target, dismiss])
  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects])
  const withTerminals = useMemo(() => new Set(sessions.filter(s => s.status !== 'deleted').map(s => s.parent_session_id)), [sessions])
  const archived = useMemo(() => sessions.filter(s => !s.agentId && s.status === 'archived')
    .sort((a, b) => eventTime(b) - eventTime(a)), [sessions])
  const inventory = useMemo(() => sessions
    .filter(s => !s.agentId && (s.status === 'active' || s.status === 'idle'))
    .sort((a, b) => Number(!!reviewReason(b, checks)) - Number(!!reviewReason(a, checks)) || eventTime(b) - eventTime(a)), [sessions, checks])
  const groupId = selection.startsWith('group:') ? groups.find(g => g.id === selection.slice(6))?.id : null
  const scope = groupId || projectById.has(selection) ? selection : ''
  const groupProjects = groupId ? projects.filter(p => p.group_id === groupId) : null
  const groupChecks = useGroupResumeChecks(groupId, projectById, sessions)
  const visits = useSessionHistory(s => groupId ? s.visits : null)
  const recent = useMemo(() => {
    const latest = new Map<string, { rank: number; at: number }>()
    for (const visit of visits ?? []) {
      if (!latest.has(visit.id)) latest.set(visit.id, { rank: latest.size, at: visit.at })
    }
    return latest
  }, [visits])
  const emptyGroup = groupProjects?.length === 0
  const matches = useMemo(() => query.trim()
    ? new Set(searchWorkspace(query, projects, sessions, [], groups).filter(m => m.type === 'session').map(m => m.id))
    : null, [query, projects, sessions, groups])
  const inScope = (s: Session) => (!scope || (groupId ? projectById.get(s.project_id)?.group_id === groupId : s.project_id === scope))
    && (!matches || matches.has(s.id))
  const scoped = inventory.filter(inScope)
  // Keep the existing order for unvisited sessions. Equal timestamps are common during fast switching.
  if (recent.size) scoped.sort((a, b) => (recent.get(a.id)?.rank ?? recent.size) - (recent.get(b.id)?.rank ?? recent.size))
  const panels = new Set(split ? getAllSessionIds(split) : [])
  const describe = (s: Session) => {
    const check = groupChecks.results?.get(s.id)
    const cachedCheck = checks[s.project_id]?.[s.id]
    const deprecated = s.type !== 'quick-terminal' && (s.provider === 'gemini' || Boolean(check?.deprecated) || Boolean(cachedCheck?.deprecated))
    const group = groupId ? groupSessionStatus(s, check) : null
    const reason = reviewReason(s, checks)
    const running = s.status === 'active'
    const location = popped.has(s.id) ? 'Popout' : panels.has(s.id) ? 'In split' : ''
    const label = group?.label || reason || (deprecated && s.status === 'idle' ? 'Deprecated' : running ? 'Running' : s.status === 'archived' ? 'Archived' : 'Idle')
    const deprecatedHint = deprecated ? 'Gemini CLI has been deprecated in Sorcerer. Create a new session with Antigravity CLI instead.' : null
    return {
      label, location,
      detail: group && !running && s.last_exit_code ? reason : location || (group && running ? 'Running' : ''),
      historyLabel: group || reason || (deprecated && s.status === 'idle') ? label : location || label,
      review: group && check !== undefined ? group.review || !!s.last_exit_code : !!reason,
      hint: group ? (check?.reason || deprecatedHint) : (cachedCheck?.reason || s.resume_reason || deprecatedHint),
      currentBranch: check?.currentBranch
    }
  }
  const views = {
    All: scoped,
    Review: scoped.filter(s => describe(s).review),
    Running: scoped.filter(s => s.status === 'active'),
    Idle: scoped.filter(s => s.status === 'idle'),
    Archived: archived.filter(inScope)
  }
  const selected = pair?.filter(id => !popped.has(id) && inventory.some(s => s.id === id)) ?? []
  const pairing = !split && pair !== null
  const filter = view === 'Archived' && (!archived.length || pairing) ? 'All' : view
  const canPair = !split && inventory.filter(s => !popped.has(s.id)).length >= 2
  const clearFilters = () => { setScope(''); setQuery(''); setManaged(null) }
  const openSession = (session: Session) => {
    dismiss?.()
    void activateSession(session.id)
  }
  const start = () => {
    dismiss?.()
    if (projects.length) openDialog('new-session', groupProjects?.length === 1 ? groupProjects[0].id : scope || undefined)
    else openDialog('add-project')
  }
  const openPair = () => {
    if (selected.length !== 2 || useUIStore.getState().splitRoot) return
    dismiss?.()
    useSessionStore.getState().setActiveSession(selected[0])
    useUIStore.getState().splitRight(selected[1])
  }

  if (!inventory.length && !archived.length && !scope && !target?.groupId) return <section className="workspace-start">
    <div className="workspace-start-heading"><WorkspaceIcon className="workspace-mark" aria-hidden="true" />{close}</div>
    <h1>{projects.length ? 'Start a session' : 'Set up your workspace'}</h1>
    <p>{projects.length ? 'Choose a project and a provider, or bring an existing conversation into Sorcerer.' : 'Add a project folder to run coding sessions and compare their work side by side.'}</p>
    <div>
      <button className="workspace-action" onClick={start}>{projects.length ? <PlusIcon /> : <FolderPlusIcon />}{projects.length ? 'New session' : 'Add project'}</button>
      {projects.length > 0 && <button className="workspace-action" onClick={() => { dismiss?.(); openDialog('import-sessions') }}>Import sessions</button>}
    </div>
  </section>

  return <section aria-label="Project sessions" className="workspace" data-group={groupId || undefined}>
    <div className="workspace-inner">
      {!dismiss && <header className="workspace-heading">
        <WorkspaceIcon className="workspace-mark" aria-hidden="true" /><h1>Workspace</h1>
        {showQuickSwitch && <button className="workspace-action" onClick={() => {
          useUIStore.getState().openSearch()
          document.querySelector<HTMLInputElement>('.search-input')?.focus()
        }}>Quick switch <kbd>Ctrl K</kbd></button>}
        {close}
      </header>}
      <div className="workspace-controls">
        <select ref={scopePicker} aria-label="Filter by project or group" value={scope} onChange={e => { setManaged(null); setScope(e.target.value) }}>
          <option value="">All projects</option>
          {groups.length > 0 && <optgroup label="Groups">
            {groups.map(g => <option key={g.id} value={'group:' + g.id}>{g.name}</option>)}
          </optgroup>}
          <optgroup label="Projects">
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </optgroup>
        </select>
        <label className="workspace-filter">
          <SearchIcon />
          <input type="search" aria-label="Filter sessions" placeholder="Filter" value={query} onChange={e => { setManaged(null); setQuery(e.target.value) }} />
        </label>
        {(canPair || pairing) && <button className="workspace-action" aria-pressed={pairing} onClick={() => {
          setManaged(null)
          if (view === 'Archived' || view === 'History') setView('All')
          setPair(pairing ? null : [])
        }}>
          <SplitHorizontalIcon />{pairing ? 'Cancel' : 'Pair sessions'}
        </button>}
        {pairing
          ? <button className="workspace-action" disabled={selected.length !== 2} onClick={openPair}>Open split ({selected.length}/2)</button>
          : <button className="workspace-action" disabled={emptyGroup} onClick={start}><PlusIcon />New session</button>}
      </div>
      {pairing && <div className="workspace-hint" role="status">
        {selected.length ? selected.map((id, i) => {
          const item = inventory.find(s => s.id === id)!
          const label = (i ? 'Right' : 'Left') + ' \u00b7 ' + (projectById.get(item.project_id)?.name || 'Project') + ' / ' + item.name
          return <button key={id} title={label} aria-label={'Remove ' + label} onClick={() => setPair(selected.filter(key => key !== id))}>&times; {label}</button>
        }) : 'Choose a left and right session. You can switch projects between picks.'}
      </div>}
      <div className="workspace-filters" role="group" aria-label="Session filters" ref={filterBar}>
        {filters.filter(f => f !== 'Archived' || (!pairing && archived.length > 0)).map(f => <button key={f} aria-pressed={filter === f} onClick={() => {
          setManaged(null)
          setView(f)
        }}>
          {f}<span>{views[f].length}</span>
        </button>)}
        {!pairing && <button className="workspace-history-tab" aria-pressed={filter === 'History'}
          onClick={() => { setManaged(null); setView('History') }}>
          <ClockIcon aria-hidden="true" />History
        </button>}
      </div>
      {!!groupChecks.count && !pairing && filter !== 'Archived' && filter !== 'History' && <div className="workspace-checks">
        <span role="status">{groupChecks.pending ? 'Checking saved conversations and branches…' : 'Select a session to inspect it or focus a running CLI.'}</span>
        <button className="workspace-action" disabled={groupChecks.pending} onClick={groupChecks.refresh}>Check again</button>
      </div>}
      {filter === 'History' ? <WorkspaceHistory inventory={inventory} projects={projectById}
        matches={inScope} clearFilters={clearFilters} open={openSession}
        status={describe} />
      : <div className="workspace-rows" key={scope + filter + query}>
        {filter === 'Review' && views.Review.length > 0 && <p className="workspace-hint">Open a session to check its exit or warning. Use its menu to archive it or remove it from Sorcerer.</p>}
        {filter === 'Archived' && views.Archived.length > 0 && <p className="workspace-hint">Choose a session to restore it to Idle or remove it from Sorcerer.</p>}
        {views[filter].length === 0 && <p className="workspace-hint" role="status">
          {emptyGroup ? 'No projects in this group. Drag a project onto the group heading in the sidebar.'
            : filter === 'Review' && !query ? 'No nonzero exits or known resume warnings.'
            : !inventory.length && filter === 'All' && !query && !scope ? 'Your sessions are in Archived. Restore one or start a new session.'
              : 'No sessions match this view.'}
          {(scope || query) && <button onClick={() => { clearFilters(); setView('All') }}>Clear filters</button>}
        </p>}
        {views[filter].map(s => {
          const { label, detail, location, review: warning, currentBranch, hint } = describe(s)
          const owner = projectById.get(s.project_id)
          const projectName = owner?.name || 'Project'
          const isArchived = s.status === 'archived'
          const running = s.status === 'active'
          const provider = formatSessionProvider(s)
          const picked = selected.indexOf(s.id)
          const stamp = eventTime(s)
          const visited = !isArchived && recent.get(s.id)?.at
          const time = visited ? 'Visited ' + dateLabel.format(visited) : stamp ? dateLabel.format(stamp * 1000) : ''
          const noteId = 'quicknotes:session:' + s.id
          const canManage = owner && !pairing && !running && !location && !pending[s.id] &&
            !panels.has(noteId) && !popped.has(noteId) && current !== noteId
          const expanded = !!(canManage && managed && sameWorkspaceTarget(managed, s))
          const toggleActions = (button: HTMLButtonElement) => {
            trigger.current = button
            setManaged(expanded ? null : s)
          }
          return <div key={s.id} className="workspace-entry">
            <button className="workspace-row" data-state={warning ? 'review' : running ? 'running' : isArchived ? 'archived' : 'idle'}
              aria-current={s.id === current ? 'true' : undefined}
              title={[projectName, s.name, s.branch, provider, s.model, hint].filter(Boolean).join(' · ')}
              aria-pressed={pairing ? picked >= 0 : undefined}
              disabled={pairing && (popped.has(s.id) || (picked < 0 && selected.length >= 2))}
              onClick={event => {
                if (isArchived && canManage) {
                  toggleActions(event.currentTarget)
                } else if (pairing) {
                  setPair(picked < 0 ? [...selected, s.id] : selected.filter(id => id !== s.id))
                } else {
                  openSession(s)
                }
              }}>
              <span className="workspace-glyph">{pairing ? (picked < 0 ? '＋' : picked ? 'R' : 'L') : warning ? <AlertTriangleIcon /> : isArchived ? <ArchiveIcon /> : <TerminalIcon />}</span>
              <span className="workspace-name">
                <strong>{s.name}</strong>
                <span className={currentBranch ? 'workspace-branch-change' : undefined}>
                  {projectName}{s.branch && <><GitBranchIcon />{s.branch}</>}{currentBranch && ' → ' + currentBranch}
                </span>
              </span>
              <span className="workspace-provider">{provider}<span>{s.model}</span></span>
              <span className="workspace-state">
                <strong>{label}</strong>
                <span>{detail || time}</span>
              </span>
            </button>
            {canManage && <button className="workspace-more" aria-label={'Actions for ' + s.name}
              title={'Manage ' + s.name} aria-expanded={!!expanded} onClick={event => toggleActions(event.currentTarget)}>
              <MoreHorizontalIcon />
            </button>}
            {expanded && owner && <WorkspaceSessionActions session={s} project={owner}
              attached={withTerminals.has(s.id)} close={closeActions} onDone={() => {
                setManaged(null)
                filterBar.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
              }} />}
          </div>
        })}
      </div>}
    </div>
  </section>
})
