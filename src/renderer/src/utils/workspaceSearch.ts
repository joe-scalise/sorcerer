import type { Agent, Project, Session } from '../types'

export interface SidebarMatch {
  type: 'project' | 'session' | 'agent'
  id: string
  name: string
  context: string
  status?: string
}

export function searchWorkspace(query: string, projects: Project[], sessions: Session[], agents: Agent[]): SidebarMatch[] {
  const text = query.trim().toLowerCase()
  if (!text) return []
  const terms = text.split(/\s+/)
  const byId = new Map(projects.map(project => [project.id, project]))
  const direct: SidebarMatch[] = []
  const related: SidebarMatch[] = []
  const archived: SidebarMatch[] = []

  function match(item: SidebarMatch, extra = '') {
    const name = item.name.toLowerCase()
    const haystack = item.type === 'project' ? name : [name, item.context, item.status === 'active' ? 'active running' : item.status, extra].join(' ').toLowerCase()
    if (!terms.every(term => haystack.includes(term))) return
    if (item.status === 'archived') archived.push(item)
    else if (name.includes(text)) direct.push(item)
    else related.push(item)
  }

  for (const session of sessions) {
    const project = byId.get(session.project_id)
    if (!project || session.status === 'deleted' || session.agentId) continue
    const context = [project.name, session.branch, session.provider, session.model].filter(Boolean).join(' · ')
    match({ type: 'session', id: session.id, name: session.name, context, status: session.status })
  }
  for (const agent of agents) {
    const context = ['Agent', agent.provider, agent.model].filter(Boolean).join(' · ')
    match({ type: 'agent', id: agent.id, name: agent.name, context, status: agent.status }, agent.description)
  }
  for (const project of projects) {
    match({ type: 'project', id: project.id, name: project.name, context: 'Show project' })
  }
  return [...direct, ...related, ...archived]
}
