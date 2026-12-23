// Decorative effects have no work to do when hidden. A reduced-motion user
// gets a single still frame, including after theme and size changes.
export function playAmbientMotion(fps: number, paint: (seconds: number) => void) {
  const motion = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null
  let timer: number | undefined
  let elapsed = 0
  let previous = 0
  let paused = false

  function tick() {
    if (document.hidden || paused) return
    const now = performance.now()
    elapsed += Math.min(0.2, (now - previous) / 1000)
    previous = now
    paint(elapsed)
    if (!motion?.matches) timer = window.setTimeout(tick, 1000 / fps)
  }

  function refresh() {
    window.clearTimeout(timer)
    timer = undefined
    if (paused) return
    previous = performance.now()
    tick()
  }

  function pause() {
    if (paused) return
    paused = true
    window.clearTimeout(timer)
    timer = undefined
  }

  function resume() {
    if (!paused) return
    paused = false
    refresh()
  }

  motion?.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return {
    refresh,
    pause,
    resume,
    stop() {
      window.clearTimeout(timer)
      timer = undefined
      motion?.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }
}
