import { memo, useEffect, useRef, useState } from 'react'
import { useProjectStore } from '../stores/useProjectStore'
import { useUIStore } from '../stores/useUIStore'
import { playAmbientMotion } from '../utils/ambientMotion'
import { ParticleCanvas } from './ParticleCanvas'
import '../styles/empty-window.css'

// Scan the two slanted edges of build/mark.svg on a 3 x 2 character grid.
// Only the glyphs change. The silhouette stays fixed during a discharge.
const columns = 48
const lines = 32
function makeBolt() {
  const cells = []
  for (let row = 0; row < lines; row++) {
    const y = (row + 0.5) / 2
    if (y < 1 || y > 15) continue
    const left = y < 9 ? 9.5 - (y - 1) * 6.5 / 8 : 7 - (y - 9) / 12
    const right = y < 7 ? 9.5 - (y - 1) / 12 : 13 - (y - 7) * 6.5 / 8
    for (let col = 0; col < columns; col++) {
      const x = (col + 0.5) / 3
      if (x < left || x > right) continue
      const edge = Math.min(x - left, right - x)
      const facet = x + y * 0.46 < 11.6
      cells.push({
        index: row * (columns + 1) + col,
        distance: y - x * 0.23,
        tone: edge < 0.3 ? 5 : facet ? 2 : 4,
        phase: (col * 31 + row * 11) % 17
      })
    }
  }
  return cells
}

const ramp = '.:+x*#%@'
const paper = Array(lines).fill(' '.repeat(columns)).join('\n')
let bolt: ReturnType<typeof makeBolt> | undefined
export function boltFrame(seconds: number) {
  const chars = paper.split('')
  const pulse = (seconds * 7 + 5) % 27 - 3
  for (const cell of bolt ??= makeBolt()) {
    const wave = Math.max(0, 1 - Math.abs(cell.distance - pulse) / 2.2)
    const shimmer = Math.round(Math.sin(cell.phase + seconds * 2.2))
    chars[cell.index] = ramp[Math.min(ramp.length - 1, cell.tone + shimmer + Math.round(4 * wave))]
  }
  return chars.join('')
}

export const AsciiBolt = memo(function AsciiBolt({ className }: { className?: string }) {
  const art = useRef<HTMLPreElement>(null)
  const loopRef = useRef<ReturnType<typeof playAmbientMotion> | null>(null)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    const pre = art.current
    if (!pre) return
    const loop = playAmbientMotion(10, seconds => { pre.textContent = boltFrame(seconds) })
    loopRef.current = loop
    return () => {
      loopRef.current = null
      loop.stop()
    }
  }, [])

  const togglePause = () => {
    const next = !paused
    setPaused(next)
    if (next) loopRef.current?.pause()
    else loopRef.current?.resume()
  }

  return (
    <pre
      ref={art}
      className={className ? `ascii-bolt ${className}` : 'ascii-bolt'}
      role="button"
      tabIndex={0}
      aria-pressed={paused}
      aria-label={paused ? 'Resume ASCII animation' : 'Pause ASCII animation'}
      title={paused ? 'Click to resume animation' : 'Click to pause animation'}
      onClick={togglePause}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          togglePause()
        }
      }}
    />
  )
})

export function EmptyWindow({ animation }: { animation: 'ascii' | 'particles' | 'off' }) {
  const hasProjects = useProjectStore(s => s.projects.length > 0)
  const openDialog = useUIStore(s => s.openDialog)
  const search = useUIStore(s => s.openSearch)
  return <section className="empty-window" aria-label="No session selected">
    {animation === 'particles' && <ParticleCanvas />}
    <div className="empty-window-center">
      {animation === 'ascii' ? <AsciiBolt /> : <div className="empty-mark" aria-hidden="true" />}
      <div className="empty-window-actions">
        <button onClick={() => openDialog(hasProjects ? 'new-session' : 'add-project')}>
          {hasProjects ? 'New session' : 'Add project'} <kbd>{hasProjects ? 'Ctrl N' : 'Ctrl P'}</kbd>
        </button>
        {hasProjects && <button onClick={search}>Quick switch <kbd>Ctrl K</kbd></button>}
      </div>
    </div>
  </section>
}
