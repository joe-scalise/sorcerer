import type { SplitBranch, SplitLeaf, SplitNode } from '../types'

export type PanelDropZone = 'center' | 'left' | 'right' | 'top' | 'bottom'

type Direction = SplitBranch['direction']
type Divider = { id: string; index: number; position: number; manual: boolean }

// Older saved layouts have no sizing flag. Only dragged dividers could differ from 50/50.
function isManual(node: SplitBranch): boolean {
  return node.manual ?? node.ratio !== 0.5
}

/**
 * Work in the coordinates of a whole row or column, independent of the order
 * in which it was split. A stack in a row occupies just one column (and vice versa).
 * Convert back to local ratios without changing the tree or remounting its panels.
 */
function measure(root: SplitBranch): Map<string, Divider> {
  const dividers = new Map<string, Divider>()
  function visit(node: SplitNode, start: number, end: number) {
    if (node.type === 'leaf' || node.direction !== root.direction) return
    const position = start + node.ratio * (end - start)
    visit(node.children[0], start, position)
    dividers.set(node.id, { id: node.id, index: dividers.size, position, manual: isManual(node) })
    visit(node.children[1], position, end)
  }
  visit(root, 0, 1)
  return dividers
}

function applyPositions(root: SplitBranch, positions: Map<string, Divider>): SplitBranch {
  function apply(node: SplitNode, start: number, end: number): SplitNode {
    if (node.type === 'leaf' || node.direction !== root.direction) return node
    const { position, manual } = positions.get(node.id)!
    const left = apply(node.children[0], start, position)
    const right = apply(node.children[1], position, end)
    const ratio = (position - start) / (end - start)
    if (left === node.children[0] && right === node.children[1] &&
        Math.abs(node.ratio - ratio) < 1e-10 && manual === isManual(node)) return node
    return { ...node, ratio, manual, children: [left, right] }
  }
  return apply(root, 0, 1) as SplitBranch
}

function distribute(root: SplitBranch, previous: SplitBranch | null): SplitBranch {
  const positions = measure(root)
  const before = previous && measure(previous)
  const dividers = [...positions.values()]
  let first = 0
  let start = 0
  let previousIndex = -1
  let changed = false

  // A manual divider bounds two independent regions. Reflow only regions
  // whose sequence of dividers changed. Balance Layout passes no prior bounds.
  for (let i = 0; i <= dividers.length; i++) {
    const divider = dividers[i]
    const oldIndex = divider ? before?.get(divider.id)?.index : before?.size
    if (oldIndex !== previousIndex + 1) changed = true
    previousIndex = oldIndex ?? -1
    if (divider && (!before || !divider.manual)) continue

    const end = divider?.position ?? 1
    if (changed) {
      const step = (end - start) / (i - first + 1)
      for (let j = first; j < i; j++) {
        dividers[j].position = start + (j - first + 1) * step
        dividers[j].manual = false
      }
    }
    first = i + 1
    changed = oldIndex === undefined
    start = end
  }
  return applyPositions(root, positions)
}

/** Reflow each changed row or column once, at its outermost split. */
function editLayout(
  node: SplitNode,
  edit: (leaf: SplitLeaf) => SplitNode | null,
  reset = false,
  parent?: Direction
): SplitNode | null {
  if (node.type === 'leaf') return edit(node)
  const left = editLayout(node.children[0], edit, reset, node.direction)
  const right = editLayout(node.children[1], edit, reset, node.direction)
  const changed = left !== node.children[0] || right !== node.children[1]
  if (!changed && !reset) return node
  const result: SplitNode | null = !left || !right ? left ?? right
    : changed ? { ...node, children: [left, right] } : node
  if (result?.type !== 'split' || result.direction !== node.direction || node.direction === parent) return result
  return distribute(result, reset ? null : node)
}

function findLeafNode(node: SplitNode, leafId: string): SplitLeaf | null {
  if (node.type === 'leaf') return node.id === leafId ? node : null
  return findLeafNode(node.children[0], leafId) ?? findLeafNode(node.children[1], leafId)
}

function areDirectOrderedSiblings(
  node: SplitNode,
  firstId: string,
  secondId: string,
  direction: Direction
): boolean {
  if (node.type === 'leaf') return false
  if (
    node.direction === direction &&
    node.children[0].type === 'leaf' &&
    node.children[1].type === 'leaf' &&
    node.children[0].id === firstId &&
    node.children[1].id === secondId
  ) {
    return true
  }
  return (
    areDirectOrderedSiblings(node.children[0], firstId, secondId, direction) ||
    areDirectOrderedSiblings(node.children[1], firstId, secondId, direction)
  )
}

export function insertSplit(
  root: SplitNode,
  leafId: string,
  direction: Direction,
  newLeaf: SplitLeaf,
  branchId: string,
  position: 'before' | 'after' = 'after'
): SplitNode {
  return editLayout(root, leaf => leaf.id !== leafId ? leaf : {
    type: 'split',
    id: branchId,
    direction,
    ratio: 0.5,
    children: position === 'before' ? [newLeaf, leaf] : [leaf, newLeaf]
  })!
}

export function swapPanels(root: SplitNode, sourceId: string, targetId: string): SplitNode {
  if (sourceId === targetId) return root
  const sourceLeaf = findLeafNode(root, sourceId)
  const targetLeaf = findLeafNode(root, targetId)
  if (!sourceLeaf || !targetLeaf) return root
  const replace = (node: SplitNode): SplitNode => {
    if (node.type === 'leaf') {
      if (node.id === sourceId) return targetLeaf
      if (node.id === targetId) return sourceLeaf
      return node
    }
    const left = replace(node.children[0])
    const right = replace(node.children[1])
    if (left === node.children[0] && right === node.children[1]) return node
    return { ...node, children: [left, right] }
  }
  return replace(root)
}

export function getDirectSiblingDirection(
  root: SplitNode,
  sourceId: string,
  targetId: string
): SplitBranch['direction'] | null {
  if (root.type === 'leaf' || sourceId === targetId) return null
  const [left, right] = root.children
  if (left.type === 'leaf' && right.type === 'leaf') {
    const isPair =
      (left.id === sourceId && right.id === targetId) ||
      (left.id === targetId && right.id === sourceId)
    if (isPair) return root.direction
  }
  return (
    getDirectSiblingDirection(left, sourceId, targetId) ??
    getDirectSiblingDirection(right, sourceId, targetId)
  )
}

export function getAvailableDropZones(
  root: SplitNode,
  sourceId: string,
  targetId: string
): PanelDropZone[] {
  if (sourceId === targetId) return []
  const siblingDirection = getDirectSiblingDirection(root, sourceId, targetId)
  if (siblingDirection === 'horizontal') return ['top', 'bottom', 'center']
  if (siblingDirection === 'vertical') return ['left', 'right', 'center']
  return ['left', 'right', 'top', 'bottom', 'center']
}

export function movePanel(
  root: SplitNode,
  sourceId: string,
  targetId: string,
  zone: PanelDropZone,
  branchId: string
): SplitNode {
  if (sourceId === targetId) return root
  const sourceLeaf = findLeafNode(root, sourceId)
  const targetLeaf = findLeafNode(root, targetId)
  if (!sourceLeaf || !targetLeaf) return root
  if (zone === 'center') return swapPanels(root, sourceId, targetId)

  const direction: Direction = zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical'
  const position: 'before' | 'after' = zone === 'left' || zone === 'top' ? 'before' : 'after'
  const firstId = position === 'before' ? sourceId : targetId
  const secondId = position === 'before' ? targetId : sourceId
  if (areDirectOrderedSiblings(root, firstId, secondId, direction)) return root

  const pruned = pruneLayout(root, (leaf) => leaf.id !== sourceId)
  if (!pruned) return root
  return insertSplit(pruned, targetId, direction, sourceLeaf, branchId, position)
}

export function pruneLayout(root: SplitNode, keep: (leaf: SplitLeaf) => boolean): SplitNode | null {
  return editLayout(root, leaf => keep(leaf) ? leaf : null)
}

export function balanceLayout(root: SplitNode): SplitNode {
  return editLayout(root, leaf => leaf, true)!
}

/** A null ratio equalizes just the two panels touching the divider. */
export function resizeSplit(root: SplitNode, dividerId: string, ratio: number | null): SplitNode {
  if (root.type === 'leaf') return root
  if (root.id === dividerId) {
    if (ratio !== null && (!Number.isFinite(ratio) || ratio === root.ratio)) return root
    const positions = measure(root)
    const dividers = [...positions.values()]
    const center = positions.get(dividerId)!
    const start = dividers[center.index - 1]?.position ?? 0
    const end = dividers[center.index + 1]?.position ?? 1
    // A neighboring split can leave a panel below the normal 20% drag limit.
    // Allow it to grow smoothly without snapping the divider on the first move.
    const margin = Math.min((end - start) * 0.2, center.position - start, end - center.position)
    center.position = ratio === null
      ? (start + end) / 2
      : Math.max(start + margin, Math.min(end - margin, ratio))
    center.manual = ratio !== null
    return applyPositions(root, positions)
  }
  const [left, right] = root.children
  const first = resizeSplit(left, dividerId, ratio)
  if (first !== left) return { ...root, children: [first, right] }
  const second = resizeSplit(right, dividerId, ratio)
  return second === right ? root : { ...root, children: [left, second] }
}
