import { create } from 'zustand'
import type { SessionResumeHealth } from '../types'

// The unfiltered overview shares checks already performed by the project tree.
// Explicit group checks use a separate, stricter snapshot.
// Never substitute a cached result for the launch-time safety check.
type Checks = Record<string, Record<string, SessionResumeHealth>>
export const useResumeChecks = create<Checks>(() => ({}))

export function shareResumeChecks(projectId: string, checks: Record<string, SessionResumeHealth>) {
  useResumeChecks.setState({ [projectId]: checks })
}

export function forgetResumeChecks(projectId: string) {
  useResumeChecks.setState(state => {
    const next = { ...state }
    delete next[projectId]
    return next
  }, true)
}
