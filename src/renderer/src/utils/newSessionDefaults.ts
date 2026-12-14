import { useProjectStore } from '../stores/useProjectStore'
import { useSessionStore } from '../stores/useSessionStore'
import { useUIStore } from '../stores/useUIStore'

function getProjectIdForSession(sessionId: string): string | null {
  if (sessionId.startsWith('quicknotes:')) {
    const [, parentType, parentId] = sessionId.split(':')
    if (parentType === 'session' && parentId) {
      sessionId = parentId
    } else {
      return null
    }
  }
  const session = useSessionStore.getState().sessions.find((item) => item.id === sessionId)
  return session?.project_id || null
}

export function resolveNewSessionProjectId(): string | null {
  const { projects } = useProjectStore.getState()
  const { activeSessionId } = useSessionStore.getState()
  const { sidebarSelection } = useUIStore.getState()

  if (sidebarSelection?.type === 'project' && projects.some(project => project.id === sidebarSelection.id)) {
    return sidebarSelection.id
  }

  if (sidebarSelection?.type === 'session') {
    const id = getProjectIdForSession(sidebarSelection.id)
    if (id && projects.some(project => project.id === id)) return id
  }

  if (sidebarSelection?.type === 'project-group') {
    const project = projects.find((item) => item.group_id === sidebarSelection.id)
    if (project) return project.id
  }

  const activeProject = activeSessionId && getProjectIdForSession(activeSessionId)
  if (activeProject && projects.some(project => project.id === activeProject)) return activeProject

  return projects.length === 1 ? projects[0].id : null
}
