import { describe, expect, it } from 'vitest'
import type { SplitBranch, SplitLeaf, SplitNode } from '../../types'
import { balanceLayout, getAvailableDropZones, getDirectSiblingDirection, insertSplit, movePanel, pruneLayout, resizeSplit, swapPanels } from '../splitLayout'
import { restoreSplitLayout } from '../restoreSplitLayout'

const leaf = (id: string, sessionId: string | null = id): SplitLeaf => ({ type: 'leaf', id, sessionId })
const branch = (id: string, left: SplitNode, right: SplitNode, ratio = 0.5): SplitBranch =>
  ({ type: 'split', id, direction: 'horizontal', children: [left, right], ratio })

function shares(node: SplitNode, size = 1): number[] {
  if (node.type === 'leaf') return [size]
  return [...shares(node.children[0], size * node.ratio), ...shares(node.children[1], size * (1 - node.ratio))]
}

function expectShares(node: SplitNode, expected: number[]) {
  const actual = shares(node)
  expect(actual).toHaveLength(expected.length)
  expected.forEach((size, i) => expect(actual[i]).toBeCloseTo(size, 8))
}

describe('automatic panel balancing', () => {
  it.each(['horizontal', 'vertical'] as const)('shares the %s axis in either split order, including more than five panels', direction => {
    let root: SplitNode = leaf('a')
    const ids = ['a']
    for (const id of ['b', 'c', 'd', 'e', 'f', 'g']) {
      const target = ids.length % 2 === 0 ? ids[0] : ids[ids.length - 1]
      root = insertSplit(root, target, direction, leaf(id), 'to-' + id)
      ids.splice(ids.indexOf(target) + 1, 0, id)
      expectShares(root, ids.map(() => 1 / ids.length))
    }
    for (const id of ['d', 'a', 'g', 'b']) {
      root = pruneLayout(root, panel => panel.id !== id)!
      ids.splice(ids.indexOf(id), 1)
      expectShares(root, ids.map(() => 1 / ids.length))
    }
  })

  it('preserves a user-sized divider through saving, splitting and closing, until Balance Layout resets it', () => {
    const pair = resizeSplit(branch('ab', leaf('a'), leaf('b')), 'ab', 0.64)
    const saved = JSON.parse(JSON.stringify(pair))
    const split = insertSplit(saved, 'b', 'horizontal', leaf('c'), 'bc')
    expectShares(split, [0.64, 0.18, 0.18])
    expectShares(pruneLayout(split, panel => panel.id !== 'c')!, [0.64, 0.36])
    expect(saved).toEqual(pair)
    const balanced = balanceLayout(split)
    expectShares(balanced, [1 / 3, 1 / 3, 1 / 3])
    expect(balanceLayout(balanced)).toBe(balanced)
    expectShares(insertSplit(balanced, 'b', 'horizontal', leaf('d'), 'bd'), [0.25, 0.25, 0.25, 0.25])
  })

  it('keeps custom sizes from older workspaces and respects the original drag bounds', () => {
    const saved = branch('ab', leaf('a'), leaf('b'), 0.7)
    expectShares(insertSplit(saved, 'a', 'horizontal', leaf('c'), 'ac'), [0.35, 0.35, 0.3])
    expectShares(resizeSplit(saved, 'ab', 3), [0.8, 0.2])
    expectShares(resizeSplit(saved, 'ab', -3), [0.2, 0.8])
    expect(resizeSplit(saved, 'ab', NaN)).toBe(saved)
    expect(resizeSplit(saved, 'missing', 0.6)).toBe(saved)
    expect(pruneLayout(saved, () => true)).toBe(saved)
  })

  it('avoids a sudden jump when resizing beside an already narrow panel', () => {
    const root = branch('ab', leaf('a'), branch('bc', leaf('b'), leaf('c')), 0.8)
    expectShares(resizeSplit(root, 'ab', 0.79), [0.79, 0.11, 0.1])
    expectShares(resizeSplit(root, 'ab', 0.81), [0.8, 0.1, 0.1])
    expectShares(resizeSplit(root, 'ab', null), [0.45, 0.45, 0.1])
  })

  it('leaves the other side of a custom divider alone when an unrelated column or row changes', () => {
    const root = branch('middle', branch('left', leaf('a'), leaf('b')), branch('right', leaf('c'), leaf('d')))
    const custom = resizeSplit(root, 'middle', 0.6)
    expectShares(custom, [0.25, 0.35, 0.15, 0.25])
    const stacked = insertSplit(custom, 'd', 'vertical', leaf('e'), 'de')
    expectShares(stacked, [0.25, 0.35, 0.15, 0.125, 0.125])
    expectShares(pruneLayout(stacked, panel => panel.id !== 'e')!, [0.25, 0.35, 0.15, 0.25])
    const added = insertSplit(custom, 'd', 'horizontal', leaf('f'), 'df')
    expectShares(added, [0.25, 0.35, 0.4 / 3, 0.4 / 3, 0.4 / 3])
    expectShares(pruneLayout(custom, panel => panel.id !== 'd')!, [0.25, 0.35, 0.4])
  })

  it('reflows merged columns on restore even when the total number of columns stays the same', () => {
    // Removing the bottom row exposes a two-column group while a different column disappears.
    const stack: SplitBranch = { ...branch('rows', branch('ab', leaf('a'), leaf('b')), leaf('bottom')), direction: 'vertical' }
    const root = balanceLayout(branch('outer', stack, branch('cd', leaf('c'), leaf('d'))))
    const restored = restoreSplitLayout(root, id => id !== 'bottom' && id !== 'd')!
    expectShares(restored, [1 / 3, 1 / 3, 1 / 3])
  })

  it('rebalances a surviving subtree when several unavailable sessions disappear on restore', () => {
    let root: SplitNode = leaf('a')
    for (const id of ['b', 'c', 'd', 'e']) {
      root = insertSplit(root, 'a', 'horizontal', leaf(id), 'to-' + id)
    }
    const restored = restoreSplitLayout(root, id => !['b', 'e'].includes(id))!
    expectShares(restored, [1 / 3, 1 / 3, 1 / 3])
  })
})

describe('balancing existing layouts', () => {
  it('equalizes only the neighboring panels even when neither is a direct child of the divider', () => {
    const root = branch('middle', branch('ab', leaf('a'), leaf('b'), 0.4), branch('cd', leaf('c'), leaf('d'), 0.3))
    const result = resizeSplit(root, 'middle', null)
    expectShares(root, [0.2, 0.3, 0.15, 0.35])
    expectShares(result, [0.2, 0.225, 0.225, 0.35])
    expectShares(balanceLayout(result), [0.25, 0.25, 0.25, 0.25])
  })

  it('counts each perpendicular stack as one column while balancing the rows inside it', () => {
    const a = leaf('a'), b = leaf('b', 'quicknotes:session:a'), c = leaf('c', null), d = leaf('d')
    const stack: SplitBranch = { ...branch('rows', b, c, 0.75), direction: 'vertical' }
    const root = branch('outer', a, branch('columns', stack, d), 0.6)
    const balanced = balanceLayout(root)
    expectShares(balanced, [1 / 3, 1 / 6, 1 / 6, 1 / 3])
    expect(balanced).toMatchObject({ id: 'outer', children: [a, { id: 'columns', children: [
      { id: 'rows', direction: 'vertical', ratio: 0.5, children: [b, c] }, d
    ] }] })
    expectShares(balanceLayout(pruneLayout(root, panel => panel.id !== 'd')!), [0.5, 0.25, 0.25])
    expect(balanceLayout(a)).toBe(a)
  })
})

describe('drag-and-drop panel rearrangement', () => {
  it('supports insertSplit with before positioning', () => {
    const root = insertSplit(leaf('a'), 'a', 'horizontal', leaf('b'), 'ba', 'before')
    expect(root).toEqual({
      type: 'split',
      id: 'ba',
      direction: 'horizontal',
      ratio: 0.5,
      children: [leaf('b'), leaf('a')]
    })
  })

  it('swaps panels in place while preserving branch ids, directions, ratios, and manual flags', () => {
    const root: SplitBranch = {
      type: 'split',
      id: 'outer',
      direction: 'horizontal',
      ratio: 0.65,
      manual: true,
      children: [
        leaf('a', 'sess-a'),
        {
          type: 'split',
          id: 'inner',
          direction: 'vertical',
          ratio: 0.35,
          manual: true,
          children: [leaf('b', 'sess-b'), leaf('c', null)]
        }
      ]
    }
    const swapped = swapPanels(root, 'a', 'c')
    expect(swapped).toEqual({
      type: 'split',
      id: 'outer',
      direction: 'horizontal',
      ratio: 0.65,
      manual: true,
      children: [
        leaf('c', null),
        {
          type: 'split',
          id: 'inner',
          direction: 'vertical',
          ratio: 0.35,
          manual: true,
          children: [leaf('b', 'sess-b'), leaf('a', 'sess-a')]
        }
      ]
    })
    expect(swapPanels(root, 'a', 'a')).toBe(root)
    expect(swapPanels(root, 'a', 'missing')).toBe(root)
    expect(swapPanels(root, 'missing', 'a')).toBe(root)
  })

  it('reshapes a 2-panel horizontal layout into all 5 zones', () => {
    const root = branch('ab', leaf('a', 'sess-a'), leaf('b', 'sess-b'), 0.65)
    root.manual = true

    // Center swap preserves ratio and manual flag
    expect(movePanel(root, 'b', 'a', 'center', 'new')).toEqual({
      type: 'split',
      id: 'ab',
      direction: 'horizontal',
      ratio: 0.65,
      manual: true,
      children: [leaf('b', 'sess-b'), leaf('a', 'sess-a')]
    })

    // Left / right edge moves reorder horizontally when needed
    expect(movePanel(root, 'b', 'a', 'left', 'ba')).toEqual({
      type: 'split',
      id: 'ba',
      direction: 'horizontal',
      ratio: 0.5,
      children: [leaf('b', 'sess-b'), leaf('a', 'sess-a')]
    })
    expect(movePanel(root, 'a', 'b', 'right', 'ba')).toEqual({
      type: 'split',
      id: 'ba',
      direction: 'horizontal',
      ratio: 0.5,
      children: [leaf('b', 'sess-b'), leaf('a', 'sess-a')]
    })

    // Top / bottom reshape horizontal -> vertical
    expect(movePanel(root, 'b', 'a', 'top', 'ba')).toEqual({
      type: 'split',
      id: 'ba',
      direction: 'vertical',
      ratio: 0.5,
      children: [leaf('b', 'sess-b'), leaf('a', 'sess-a')]
    })
    expect(movePanel(root, 'b', 'a', 'bottom', 'ab-v')).toEqual({
      type: 'split',
      id: 'ab-v',
      direction: 'vertical',
      ratio: 0.5,
      children: [leaf('a', 'sess-a'), leaf('b', 'sess-b')]
    })
  })

  it('returns the original tree for self moves, unknown ids, and already-positioned direct siblings', () => {
    const horiz: SplitBranch = {
      type: 'split',
      id: 'h',
      direction: 'horizontal',
      ratio: 0.68,
      manual: true,
      children: [leaf('a'), leaf('b')]
    }
    expect(movePanel(horiz, 'a', 'a', 'left', 'x')).toBe(horiz)
    expect(movePanel(horiz, 'a', 'missing', 'top', 'x')).toBe(horiz)
    expect(movePanel(horiz, 'missing', 'a', 'top', 'x')).toBe(horiz)
    // Already [a, b] horizontally
    expect(movePanel(horiz, 'a', 'b', 'left', 'x')).toBe(horiz)
    expect(movePanel(horiz, 'b', 'a', 'right', 'x')).toBe(horiz)

    const vert: SplitBranch = {
      type: 'split',
      id: 'v',
      direction: 'vertical',
      ratio: 0.32,
      manual: true,
      children: [leaf('a'), leaf('b')]
    }
    // Already [a, b] vertically
    expect(movePanel(vert, 'a', 'b', 'top', 'x')).toBe(vert)
    expect(movePanel(vert, 'b', 'a', 'bottom', 'x')).toBe(vert)
  })

  it('rearranges a 3-panel nested layout cleanly across zones', () => {
    const nested: SplitBranch = {
      type: 'split',
      id: 'outer',
      direction: 'horizontal',
      ratio: 0.5,
      children: [
        leaf('a', 'sess-a'),
        {
          type: 'split',
          id: 'inner',
          direction: 'vertical',
          ratio: 0.5,
          children: [leaf('b', 'sess-b'), leaf('c', 'sess-c')]
        }
      ]
    }

    // Move c to top of a -> V(c, a) on the left, b alone on the right
    const movedTop = movePanel(nested, 'c', 'a', 'top', 'ca')
    expect(movedTop).toEqual({
      type: 'split',
      id: 'outer',
      direction: 'horizontal',
      ratio: 0.5,
      children: [
        {
          type: 'split',
          id: 'ca',
          direction: 'vertical',
          ratio: 0.5,
          children: [leaf('c', 'sess-c'), leaf('a', 'sess-a')]
        },
        leaf('b', 'sess-b')
      ]
    })

    // Move a to bottom of c -> collapses outer, leaves V(b, V(c, a)) balanced to 1/3 each
    const movedBottom = movePanel(nested, 'a', 'c', 'bottom', 'ca')
    expectShares(movedBottom, [1 / 3, 1 / 3, 1 / 3])
    expect(movedBottom).toMatchObject({
      type: 'split',
      direction: 'vertical',
      children: [
        leaf('b', 'sess-b'),
        {
          type: 'split',
          id: 'ca',
          direction: 'vertical',
          children: [leaf('c', 'sess-c'), leaf('a', 'sess-a')]
        }
      ]
    })
  })

  it('reports direct sibling direction and available drop zones accurately', () => {
    const horiz = branch('h', leaf('a'), leaf('b'))
    expect(getDirectSiblingDirection(horiz, 'a', 'b')).toBe('horizontal')
    expect(getDirectSiblingDirection(horiz, 'b', 'a')).toBe('horizontal')
    expect(getDirectSiblingDirection(horiz, 'a', 'a')).toBeNull()
    expect(getAvailableDropZones(horiz, 'a', 'b')).toEqual(['top', 'bottom', 'center'])
    expect(getAvailableDropZones(horiz, 'a', 'a')).toEqual([])

    const vert: SplitBranch = {
      type: 'split',
      id: 'v',
      direction: 'vertical',
      ratio: 0.5,
      children: [leaf('a'), leaf('b')]
    }
    expect(getDirectSiblingDirection(vert, 'a', 'b')).toBe('vertical')
    expect(getAvailableDropZones(vert, 'a', 'b')).toEqual(['left', 'right', 'center'])

    // 3-panel [[A | B] / C]: A & B are direct horizontal siblings; A & C are not siblings
    const nested: SplitBranch = {
      type: 'split',
      id: 'outer',
      direction: 'vertical',
      ratio: 0.5,
      children: [branch('top', leaf('a'), leaf('b')), leaf('c')]
    }
    expect(getDirectSiblingDirection(nested, 'a', 'b')).toBe('horizontal')
    expect(getDirectSiblingDirection(nested, 'a', 'c')).toBeNull()
    expect(getAvailableDropZones(nested, 'a', 'b')).toEqual(['top', 'bottom', 'center'])
    expect(getAvailableDropZones(nested, 'a', 'c')).toEqual(['left', 'right', 'top', 'bottom', 'center'])
  })
})
