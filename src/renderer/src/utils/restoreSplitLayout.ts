import type { SplitNode } from '../types'
import { pruneLayout } from './splitLayout'

/** Drop unavailable saved targets without leaving abandoned split panes. */
export function restoreSplitLayout(node: SplitNode, isAvailable: (id: string) => boolean): SplitNode | null {
  return pruneLayout(node, leaf => !leaf.sessionId || isAvailable(leaf.sessionId))
}
