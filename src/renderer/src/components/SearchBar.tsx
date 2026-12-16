import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { SearchIcon, FolderIcon, GroupIcon, BotIcon, SessionWindowIcon } from './icons'
import { useUIStore } from '../stores/useUIStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { getFeatures } from '../features'
import { activateSession } from '../utils/activateSession'
import { revealProject } from '../utils/revealProject'
import { searchWorkspace, type SidebarMatch } from '../utils/workspaceSearch'
import '../styles/workspaceSearch.css'

export function SearchBar({ children }: { children: ReactNode }) {
  const { searchQuery, searchOpen, openSearch, setSearchQuery, closeSearch } = useUIStore()
  const visible = searchOpen || Boolean(searchQuery)
  const searching = Boolean(searchQuery.trim())
  const projects = useProjectStore(s => searching ? s.projects : null)
  const groups = useProjectStore(s => searching ? s.groups : null)
  const sessions = useSessionStore(s => searching ? s.sessions : null)
  const agents = useAgentStore(s => searching && getFeatures().standaloneAgents ? s.agents : null)
  const agentGroups = useAgentStore(s => searching && getFeatures().standaloneAgents ? s.groups : null)
  const inputRef = useRef<HTMLInputElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [cursor, setCursor] = useState(0)
  const results = useMemo(() => projects && sessions
    ? searchWorkspace(searchQuery, projects, sessions, agents ?? [], groups ?? [], agentGroups ?? [])
    : [], [searchQuery, projects, sessions, agents, groups, agentGroups])
  const index = Math.min(cursor, results.length - 1)
  const selected = results[index]

  // Restore the control that was replaced by the input, without stealing
  // focus on the initial render or when returning to a terminal.
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    if (visible) inputRef.current?.focus()
    else if (wasOpen.current && document.activeElement === document.body) toggleRef.current?.focus()
    wasOpen.current = visible
  }, [visible])
  useEffect(() => { setCursor(0) }, [searchQuery])
  useEffect(() => {
    if (selected) document.getElementById(`search-match-${index}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [index, selected])

  function choose(item: SidebarMatch) {
    if (item.type === 'group') {
      useUIStore.getState().openWorkspace(item.id)
      return
    }
    if (item.type !== 'project') {
      closeSearch()
      void activateSession(item.id)
      return
    }
    const project = projects?.find(project => project.id === item.id)
    if (project) revealProject(project)
  }

  return (
    <>
      <div className="action-bar stagger-2">
        {visible ? <div className="search-container" id="sidebar-search">
          <SearchIcon className="search-icon" />
          <input
            ref={inputRef}
            className="search-input"
            type="text"
            placeholder="Search…"
            role="combobox"
            aria-autocomplete="list"
            aria-describedby="workspace-search-help"
            aria-expanded={searching}
            aria-controls={searching ? 'workspace-matches' : undefined}
            aria-activedescendant={selected ? `search-match-${index}` : undefined}
            aria-label={getFeatures().standaloneAgents ? 'Search projects, sessions, and agents' : 'Search projects and sessions'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={e => {
              if (!selected || e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
              if (e.key === 'Enter') {
                e.preventDefault()
                choose(selected)
              } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                setCursor((index + (e.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length)
              }
            }}
          />
          <span hidden id="workspace-search-help">
            Search by group, name, branch, provider or model. Use Up and Down to move, Enter to open and Escape to clear or close.
          </span>
          <button
            className="search-clear"
            aria-label={searchQuery ? 'Clear search' : 'Close search'}
            title={searchQuery ? 'Clear search (Esc)' : 'Close search (Esc)'}
            onClick={() => {
              if (searchQuery) {
                setSearchQuery('')
                inputRef.current?.focus()
              } else {
                closeSearch()
              }
            }}
          >
            &times;
          </button>
        </div> : <button type="button" ref={toggleRef} className="action-btn sidebar-search-toggle"
          onClick={openSearch} aria-label="Quick switch — search projects and sessions" title="Search projects and sessions (Ctrl+K)">
          <SearchIcon />
          <span>Quick switch</span>
          <kbd>Ctrl K</kbd>
        </button>}
        {children}
      </div>
      {searching && <>
        <div className="workspace-search-summary">
          <span role="status">{results.length === 0 ? 'No matches' : `${results.length} ${results.length === 1 ? 'match' : 'matches'}`}</span>
          {selected && <span>↑ ↓ Move · Enter Open</span>}
        </div>
        {!selected && <p className="workspace-search-hint">Try a group, project, branch, provider or model.</p>}
        <div className="workspace-matches" id="workspace-matches" role="listbox" aria-label="Search results">
          {results.map((item, i) => {
            const Icon = item.type === 'group' ? GroupIcon : item.type === 'project' ? FolderIcon : item.type === 'agent' ? BotIcon : SessionWindowIcon
            return (
              <div key={item.type + item.id} id={`search-match-${i}`} role="option" aria-selected={index === i}
                className="workspace-match" title={item.name + '\n' + item.context}
                onMouseDown={e => e.preventDefault()} onClick={() => choose(item)}>
                <Icon />
                <span className="workspace-match-name">{item.name}</span>
                <span className="workspace-match-status">{item.status === 'active' ? 'Running' : item.status}</span>
                <span className="workspace-match-context">{item.context}</span>
              </div>
            )
          })}
        </div>
      </>}
    </>
  )
}
