import { describe, expect, it } from 'vitest'
import {
  PANEL_DRAG_MIME,
  PANEL_DROP_EDGE_THRESHOLD,
  computePanelDropZone,
  getPanelDropZoneLabel
} from '../panelDragDrop'

const rect = { left: 100, top: 200, width: 400, height: 200 }

describe('panelDragDrop utilities', () => {
  it('exports the expected MIME type and edge threshold', () => {
    expect(PANEL_DRAG_MIME).toBe('application/x-sorcerer-panel')
    expect(PANEL_DROP_EDGE_THRESHOLD).toBe(0.28)
  })

  it('classifies center and all four edges accurately', () => {
    // Exact center (0.5, 0.5)
    expect(computePanelDropZone(rect, 300, 300)).toBe('center')
    // Inner boundary right at threshold (0.28, 0.28)
    expect(computePanelDropZone(rect, 100 + 400 * 0.28, 200 + 200 * 0.28)).toBe('center')
    // Left edge (0.1, 0.5)
    expect(computePanelDropZone(rect, 140, 300)).toBe('left')
    // Right edge (0.9, 0.5)
    expect(computePanelDropZone(rect, 460, 300)).toBe('right')
    // Top edge (0.5, 0.1)
    expect(computePanelDropZone(rect, 300, 220)).toBe('top')
    // Bottom edge (0.5, 0.9)
    expect(computePanelDropZone(rect, 300, 380)).toBe('bottom')
  })

  it('handles corner tie-breaking deterministically', () => {
    // Top-left corner (0, 0): dLeft === dTop === 0 -> 'left'
    expect(computePanelDropZone(rect, 100, 200)).toBe('left')
    // Top-right corner (1, 0): dRight === dTop === 0 -> 'right'
    expect(computePanelDropZone(rect, 500, 200)).toBe('right')
    // Bottom-left corner (0, 1): dLeft === dBottom === 0 -> 'left'
    expect(computePanelDropZone(rect, 100, 400)).toBe('left')
    // Bottom-right corner (1, 1): dRight === dBottom === 0 -> 'right'
    expect(computePanelDropZone(rect, 500, 400)).toBe('right')
    // Near top edge inside horizontal margin (0.25, 0.1) -> closer to top
    expect(computePanelDropZone(rect, 200, 220)).toBe('top')
    // Near bottom edge inside horizontal margin (0.75, 0.9) -> closer to bottom
    expect(computePanelDropZone(rect, 400, 380)).toBe('bottom')
  })

  it('returns null for out-of-bounds and zero-size rects', () => {
    expect(computePanelDropZone({ left: 0, top: 0, width: 0, height: 100 }, 0, 50)).toBeNull()
    expect(computePanelDropZone({ left: 0, top: 0, width: 100, height: 0 }, 50, 0)).toBeNull()
    expect(computePanelDropZone({ left: 0, top: 0, width: -10, height: 100 }, 0, 50)).toBeNull()
    expect(computePanelDropZone(rect, 99, 300)).toBeNull()
    expect(computePanelDropZone(rect, 501, 300)).toBeNull()
    expect(computePanelDropZone(rect, 300, 199)).toBeNull()
    expect(computePanelDropZone(rect, 300, 401)).toBeNull()
  })

  it('filters edges using allowedZones and falls back to center or null', () => {
    // Horizontal siblings allow ['top', 'bottom', 'center']
    const horizAllowed = ['top', 'bottom', 'center'] as const
    expect(computePanelDropZone(rect, 110, 300, horizAllowed)).toBe('center') // left edge suppressed
    expect(computePanelDropZone(rect, 490, 300, horizAllowed)).toBe('center') // right edge suppressed
    expect(computePanelDropZone(rect, 300, 300, horizAllowed)).toBe('center')
    expect(computePanelDropZone(rect, 300, 220, horizAllowed)).toBe('top')
    expect(computePanelDropZone(rect, 300, 380, horizAllowed)).toBe('bottom')

    // Vertical siblings allow ['left', 'right', 'center']
    const vertAllowed = ['left', 'right', 'center'] as const
    expect(computePanelDropZone(rect, 300, 210, vertAllowed)).toBe('center') // top edge suppressed
    expect(computePanelDropZone(rect, 300, 390, vertAllowed)).toBe('center') // bottom edge suppressed
    expect(computePanelDropZone(rect, 300, 300, vertAllowed)).toBe('center')
    expect(computePanelDropZone(rect, 120, 300, vertAllowed)).toBe('left')
    expect(computePanelDropZone(rect, 480, 300, vertAllowed)).toBe('right')

    // Empty allowed list returns null
    expect(computePanelDropZone(rect, 300, 300, [])).toBeNull()
    // Edge-only allowed list returns null when pointer is in center
    expect(computePanelDropZone(rect, 300, 300, ['top', 'bottom'])).toBeNull()
  })

  it('returns user-facing labels for every drop zone', () => {
    expect(getPanelDropZoneLabel('center')).toBe('Swap')
    expect(getPanelDropZoneLabel('left')).toBe('Dock Left')
    expect(getPanelDropZoneLabel('right')).toBe('Dock Right')
    expect(getPanelDropZoneLabel('top')).toBe('Dock Top')
    expect(getPanelDropZoneLabel('bottom')).toBe('Dock Bottom')
  })
})
