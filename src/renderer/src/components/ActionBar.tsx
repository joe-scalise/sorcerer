import { PlusIcon, FolderPlusIcon, BotIcon, SearchIcon, PanelLeftOpenIcon } from './icons'
import { useUIStore } from '../stores/useUIStore'
import { getFeatures } from '../features'

export function ActionBar({ collapsed }: { collapsed: boolean }) {
  const { openDialog, openSearch, searchOpen, searchQuery, toggleSidebarCollapse } = useUIStore()

  return (
    <div className={`action-bar stagger-2${collapsed ? ' action-bar--collapsed' : ''}`}>
      {collapsed && (
        <button className="action-btn action-btn--icon" onClick={toggleSidebarCollapse} aria-label="Expand sidebar" title="Expand sidebar">
          <PanelLeftOpenIcon />
        </button>
      )}
      <button
        className={`action-btn ${collapsed ? 'action-btn--icon' : 'action-btn--create'}`}
        onClick={() => openDialog('new-session')}
        aria-label="New session"
        title="New session (Ctrl+N)"
      >
        <PlusIcon />
        {!collapsed && <span>New session</span>}
      </button>
      <button
        className={`action-btn ${collapsed ? 'action-btn--icon' : 'action-btn--create action-btn--project'}`}
        onClick={() => openDialog('add-project')}
        aria-label="New project"
        title="New project (Ctrl+P)"
      >
        <FolderPlusIcon />
        {!collapsed && <span>New project</span>}
      </button>
      {getFeatures().standaloneAgents && <button className="action-btn action-btn--icon" onClick={() => openDialog('add-agent')} aria-label="New Agent" title="New Agent">
        <BotIcon />
      </button>}
      <button
        className={`action-btn action-btn--icon sidebar-search-toggle${searchQuery ? ' action-btn--search-active' : ''}`}
        onClick={() => {
          openSearch()
          document.querySelector<HTMLInputElement>('.search-input')?.focus()
        }}
        aria-label={searchQuery ? 'Search (filter active)' : 'Search'}
        title="Search (Ctrl+K)"
        aria-expanded={!collapsed && Boolean(searchOpen || searchQuery)}
        aria-controls={!collapsed && (searchOpen || searchQuery) ? 'sidebar-search' : undefined}
      >
        <SearchIcon />
      </button>
    </div>
  )
}
