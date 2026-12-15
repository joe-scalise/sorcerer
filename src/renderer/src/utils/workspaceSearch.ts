import type { Agent, AgentGroup, Project, ProjectGroup, Session } from '../types'

export interface SidebarMatch {
  type: 'group' | 'project' | 'session' | 'agent'
  id: string
  name: string
  context: string
  status?: string
}

export function searchWorkspace(
  query: string, projects: Project[], sessions: Session[], agents: Agent[],
  groups: ProjectGroup[] = [], agentGroups: AgentGroup[] = []
): SidebarMatch[] {
  const text = query.trim().toLowerCase()
  if (!text) return []
  const terms = text.split(/\s+/)
  const byId = new Map(projects.map(project => [project.id, project]))
  const groupNames = new Map(groups.map(group => [group.id, group.name]))
  const agentGroupNames = new Map(agentGroups.map(group => [group.id, group.name]))
  const exact: SidebarMatch[] = []
  const direct: SidebarMatch[] = []
  const related: SidebarMatch[] = []
  const archived: SidebarMatch[] = []

  function match(item: SidebarMatch, extra = '') {
    const name = item.name.toLowerCase()
    const context = item.type === 'project' || item.type === 'group' ? '' : item.context
    const haystack = [name, context, item.status === 'active' ? 'active running' : item.status, extra].join(' ').toLowerCase()
    if (!terms.every(term => haystack.includes(term))) return
    if (item.status === 'archived') archived.push(item)
    else if (name === text) exact.push(item)
    else if (name.includes(text)) direct.push(item)
    else related.push(item)
  }

  for (const group of groups) {
    match({ type: 'group', id: group.id, name: group.name, context: 'Open in Workspace' })
  }
  for (const session of sessions) {
    const project = byId.get(session.project_id)
    if (!project || session.status === 'deleted' || session.agentId) continue
    const group = project.group_id && groupNames.get(project.group_id)
    const context = [project.name, group, session.branch, session.provider, session.model].filter(Boolean).join(' · ')
    match({ type: 'session', id: session.id, name: session.name, context, status: session.status })
  }
  for (const agent of agents) {
    const group = agent.group_id && agentGroupNames.get(agent.group_id)
    const context = ['Agent', group, agent.provider, agent.model].filter(Boolean).join(' · ')
    match({ type: 'agent', id: agent.id, name: agent.name, context, status: agent.status }, agent.description)
  }
  for (const project of projects) {
    const group = project.group_id && groupNames.get(project.group_id)
    match({ type: 'project', id: project.id, name: project.name, context: group ? 'Show project · ' + group : 'Show project' }, group || '')
  }
  return [...exact, ...direct, ...related, ...archived]
}
