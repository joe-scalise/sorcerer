import { useUIStore } from '../stores/useUIStore'
import type { Project } from '../types'

/** Reveal a search result or a newly added project without changing the user's sidebar width or mode. */
export function revealProject(project: Project, sessionId?: string) {
  const group = project.group_id
  useUIStore.setState(state => ({
    searchOpen: false,
    searchQuery: '',
    sidebarSelection: sessionId ? { type: 'session', id: sessionId } : { type: 'project', id: project.id },
    expandedGroups: group && !state.expandedGroups.has(group) ? new Set(state.expandedGroups).add(group) : state.expandedGroups,
    expandedProjects: state.expandedProjects.has(project.id) ? state.expandedProjects : new Set(state.expandedProjects).add(project.id)
  }))
  if (sessionId) return // Session rows already scroll into view on activation.
  requestAnimationFrame(() => {
    const row = Array.from(document.querySelectorAll<HTMLElement>('[data-project-id]')).find(el => el.dataset.projectId === project.id)
    if (!useUIStore.getState().activeDialog) row?.querySelector<HTMLButtonElement>('.project-create')?.focus()
    row?.scrollIntoView?.({ block: 'nearest' })
  })
}
