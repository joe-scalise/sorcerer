import type { PanelDropZone } from './splitLayout'

export const PANEL_DRAG_MIME = 'application/x-sorcerer-panel'
export const PANEL_DROP_EDGE_THRESHOLD = 0.28

const DROP_ZONE_LABELS: Record<PanelDropZone, string> = {
  center: 'Swap',
  left: 'Dock Left',
  right: 'Dock Right',
  top: 'Dock Top',
  bottom: 'Dock Bottom'
}

export function computePanelDropZone(
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
  allowedZones?: readonly PanelDropZone[]
): PanelDropZone | null {
  if (rect.width <= 0 || rect.height <= 0) return null
  const nx = (clientX - rect.left) / rect.width
  const ny = (clientY - rect.top) / rect.height
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || nx < 0 || nx > 1 || ny < 0 || ny > 1) {
    return null
  }
  const allows = (zone: PanelDropZone) => !allowedZones || allowedZones.includes(zone)
  const allCandidates: Array<{ zone: PanelDropZone; distance: number }> = [
    { zone: 'left', distance: nx },
    { zone: 'right', distance: 1 - nx },
    { zone: 'top', distance: ny },
    { zone: 'bottom', distance: 1 - ny }
  ]
  const candidates = allCandidates.filter(
    (candidate) => allows(candidate.zone) && candidate.distance < PANEL_DROP_EDGE_THRESHOLD
  )

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.distance - b.distance)
    return candidates[0].zone
  }
  return allows('center') ? 'center' : null
}

export function getPanelDropZoneLabel(zone: PanelDropZone): string {
  return DROP_ZONE_LABELS[zone]
}
