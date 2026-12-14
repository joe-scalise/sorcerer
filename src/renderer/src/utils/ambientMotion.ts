// Decorative effects have no work to do when hidden. A reduced-motion user
// gets a single still frame, including after theme and size changes.
export function playAmbientMotion(fps: number, paint: (seconds: number) => void) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let timer: number | undefined
  let elapsed = 0
  let previous = 0

  function tick() {
    if (document.hidden) return
    const now = performance.now()
    elapsed += Math.min(0.2, (now - previous) / 1000)
    previous = now
    paint(elapsed)
    if (!motion.matches) timer = window.setTimeout(tick, 1000 / fps)
  }

  function refresh() {
    window.clearTimeout(timer)
    previous = performance.now()
    tick()
  }

  motion.addEventListener('change', refresh)
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return {
    refresh,
    stop() {
      window.clearTimeout(timer)
      motion.removeEventListener('change', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }
}
