import { BotIcon, ComposeIcon, FolderPlusIcon, SearchIcon, PanelLeftOpenIcon } from './icons'
import { useUIStore } from '../stores/useUIStore'
import { useProjectStore } from '../stores/useProjectStore'
import { getFeatures } from '../features'
import { SearchBar } from './SearchBar'

export function ActionBar({ collapsed }: { collapsed: boolean }) {
  const { openDialog, openSearch, searchOpen, searchQuery, toggleSidebarCollapse } = useUIStore()
  const hasProjects = useProjectStore(s => s.projects.length > 0)
  const canSearch = hasProjects || getFeatures().standaloneAgents || searchOpen || Boolean(searchQuery)
  const actions = <>
    {hasProjects && (
      <button className="action-btn action-btn--icon" onClick={() => openDialog('new-session')}
        aria-label="New session" title="New session (Ctrl+N)">
        <ComposeIcon />
      </button>
    )}
    {collapsed && (
      <button className="action-btn action-btn--icon" onClick={() => openDialog('add-project')}
        aria-label="Add project" title="Add project (Ctrl+P)">
        <FolderPlusIcon />
      </button>
    )}
    {getFeatures().standaloneAgents && (
      <button className="action-btn action-btn--icon" onClick={() => openDialog('add-agent')} aria-label="New Agent" title="New Agent">
        <BotIcon />
      </button>
    )}
  </>

  if (!collapsed) return canSearch ? <SearchBar>{actions}</SearchBar> : null

  return (
    <div className="action-bar stagger-2 action-bar--collapsed">
      <button className="action-btn action-btn--icon" onClick={toggleSidebarCollapse} aria-label="Expand sidebar" title="Expand sidebar (Ctrl+B)">
        <PanelLeftOpenIcon />
      </button>
      {canSearch && <button
        className={`action-btn action-btn--icon sidebar-search-toggle${searchQuery ? ' action-btn--search-active' : ''}`}
        onClick={openSearch}
        aria-label={searchQuery ? 'Search (filter active)' : 'Search'}
        title="Search (Ctrl+K)"
      >
        <SearchIcon />
      </button>}
      {actions}
    </div>
  )
}
