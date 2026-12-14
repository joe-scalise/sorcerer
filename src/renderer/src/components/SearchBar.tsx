import { useEffect, useMemo, useRef, useState } from 'react'
import { SearchIcon, FolderIcon, BotIcon, SessionWindowIcon } from './icons'
import { useUIStore } from '../stores/useUIStore'
import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useAgentStore } from '../stores/useAgentStore'
import { getFeatures } from '../features'
import { activateSession } from '../utils/activateSession'
import { searchWorkspace, type SidebarMatch } from '../utils/workspaceSearch'
import '../styles/workspaceSearch.css'

export function SearchBar() {
  const visible = useUIStore(s => s.searchOpen || Boolean(s.searchQuery))
  return visible ? <WorkspaceSearch /> : null
}

function WorkspaceSearch() {
  const { searchQuery, setSearchQuery, closeSearch } = useUIStore()
  const projects = useProjectStore(s => s.projects)
  const sessions = useSessionStore(s => s.sessions)
  const agents = useAgentStore(s => s.agents)
  const inputRef = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState(0)
  const searching = Boolean(searchQuery.trim())
  const results = useMemo(() => searchWorkspace(searchQuery, projects, sessions,
    getFeatures().standaloneAgents ? agents : []), [searchQuery, projects, sessions, agents])
  const index = Math.min(cursor, results.length - 1)
  const selected = results[index]

  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => { setCursor(0) }, [searchQuery])
  useEffect(() => {
    if (selected) document.getElementById(`search-match-${index}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [index, selected])

  function choose(item: SidebarMatch) {
    closeSearch()
    if (item.type !== 'project') {
      void activateSession(item.id)
      return
    }
    const group = projects.find(project => project.id === item.id)?.group_id
    const ui = useUIStore.getState()
    ui.setSidebarSelection({ type: 'project', id: item.id })
    if (group && !ui.expandedGroups.has(group)) ui.toggleGroup(group)
    if (!ui.expandedProjects.has(item.id)) ui.toggleProject(item.id)
    requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-project-id]')).find(el => el.dataset.projectId === item.id)
      row?.querySelector<HTMLButtonElement>('.tree-item-actions')?.focus()
      row?.scrollIntoView?.({ block: 'nearest' })
    })
  }

  return (
    <>
      <div className="search-container" id="sidebar-search">
        <div className="search-wrapper">
          <SearchIcon className="search-icon" />
          <input
            ref={inputRef}
            className="search-input"
            type="text"
            placeholder="Find a session…"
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
            Search by name, branch, provider or model. Use Up and Down to move, Enter to open and Escape to clear or close.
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
                document.querySelector<HTMLButtonElement>('.sidebar-search-toggle')?.focus()
              }
            }}
          >
            &times;
          </button>
        </div>
      </div>
      {searching && <>
        <div className="workspace-search-summary">
          <span role="status">{results.length === 0 ? 'No matches' : `${results.length} ${results.length === 1 ? 'match' : 'matches'}`}</span>
          {selected && <span>↑ ↓ Move · Enter Open</span>}
        </div>
        {!selected && <p className="workspace-search-hint">Try a project, branch, provider or model.</p>}
        <div className="workspace-matches" id="workspace-matches" role="listbox" aria-label="Search results">
          {results.map((item, i) => {
            const Icon = item.type === 'project' ? FolderIcon : item.type === 'agent' ? BotIcon : SessionWindowIcon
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
