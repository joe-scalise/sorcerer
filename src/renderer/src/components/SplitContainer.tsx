import { useRef, type ReactElement } from 'react'
import type { SplitBranch } from '../types'

interface SplitContainerProps {
  node: SplitBranch
  children: [ReactElement, ReactElement]
  onResize: (dividerId: string, ratio: number | null) => void
}

interface Drag {
  pointerId: number
  start: number
  size: number
  ratio: number
}

// Count one trailing gutter per panel. Taking a share of (size + gutter)
// and subtracting one gutter makes nested thirds line up to the pixel.
function paneSize(share: number) {
  return { flexBasis: `calc(${share * 100}% - var(--split-divider-size) * ${1 - share})` }
}

export function SplitContainer({ node, children, onResize }: SplitContainerProps) {
  const drag = useRef<Drag | null>(null)
  const horizontal = node.direction === 'horizontal'
  const dimension = horizontal ? 'width' : 'height'
  const equalize = () => onResize(node.id, null)
  const endDrag = () => { drag.current = null }

  return (
    <div className={`split-container split-container--${node.direction}`}>
      <div className="split-pane" style={paneSize(node.ratio)}>{children[0]}</div>
      <div
        className={`split-divider split-divider--${node.direction}`}
        role="separator"
        tabIndex={0}
        aria-label={horizontal ? 'Resize columns' : 'Resize rows'}
        aria-orientation={horizontal ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(node.ratio * 100)}
        title="Drag to resize. Double-click or press Enter to equalize adjacent panels."
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return
          event.preventDefault()
          const divider = event.currentTarget
          const size = divider.parentElement!.getBoundingClientRect()[dimension] +
            divider.getBoundingClientRect()[dimension]
          if (size <= 0) return
          divider.setPointerCapture(event.pointerId)
          drag.current = {
            pointerId: event.pointerId,
            start: horizontal ? event.clientX : event.clientY,
            size,
            ratio: node.ratio
          }
        }}
        onPointerMove={event => {
          const current = drag.current
          if (!current || current.pointerId !== event.pointerId) return
          const delta = (horizontal ? event.clientX : event.clientY) - current.start
          onResize(node.id, current.ratio + delta / current.size)
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={equalize}
        onKeyDown={event => {
          if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
          const { key } = event
          if (key === 'Enter') equalize()
          else if (key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) onResize(node.id, node.ratio - 0.02)
          else if (key === (horizontal ? 'ArrowRight' : 'ArrowDown')) onResize(node.id, node.ratio + 0.02)
          else return
          event.preventDefault()
          event.stopPropagation()
        }}
      />
      <div className="split-pane" style={paneSize(1 - node.ratio)}>{children[1]}</div>
    </div>
  )
}
