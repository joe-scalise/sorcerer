import { useRef, useEffect } from 'react'
import { playAmbientMotion } from '../utils/ambientMotion'

interface ParticleCanvasProps {
  count?: number
  color?: string
  brightness?: number
  className?: string
}

function spark() {
  return {
    x: Math.random(), y: Math.random(),
    size: 0.6 + Math.random() * 1.35,
    speed: 9 + Math.random() * 15,
    drift: 3 + Math.random() * 12,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.25 + Math.random() * 0.47
  }
}

export function ParticleCanvas({ count, color, brightness = 1, className }: ParticleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const brightnessRef = useRef(brightness)
  const refreshRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    brightnessRef.current = brightness
    refreshRef.current?.()
  }, [brightness])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const themeColor = () => color || getComputedStyle(canvas).getPropertyValue('--accent').trim() || 'currentColor'
    let activeColor = themeColor()
    let width = 0
    let height = 0
    const particles: ReturnType<typeof spark>[] = []

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      width = rect.width
      height = rect.height
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const target = Math.min(160, count ?? Math.max(12, Math.floor(width * height / 9500)))
      while (particles.length < target) particles.push(spark())
      particles.length = target
    }

    resize()
    let last = 0
    const loop = playAmbientMotion(24, seconds => {
      const delta = seconds - last
      last = seconds
      if (!width || !height) return
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = activeColor
      for (const p of particles) {
        // Travel the entire panel, fading only at its edges. Normalized
        // positions retain the distribution when the window is resized.
        p.y -= delta * p.speed / height
        if (p.y < 0) {
          p.y += 1
          p.x = Math.random()
        }
        const x = p.x * width + Math.sin(seconds * 0.46 + p.phase) * p.drift
        const fade = Math.min(1, 9 * p.y, 9 * (1 - p.y))
        ctx.globalAlpha = p.alpha * brightnessRef.current * fade
        ctx.beginPath()
        ctx.arc(x, p.y * height, p.size, 0, Math.PI * 2)
        ctx.fill()
      }
    })
    refreshRef.current = loop.refresh
    const onThemeChange = () => {
      activeColor = themeColor()
      loop.refresh()
    }
    const observer = new ResizeObserver(() => {
      resize()
      loop.refresh()
    })
    observer.observe(canvas)
    window.addEventListener('sorcerer:themeChange', onThemeChange)
    return () => {
      loop.stop()
      refreshRef.current = null
      observer.disconnect()
      window.removeEventListener('sorcerer:themeChange', onThemeChange)
    }
  }, [count, color])

  return <canvas ref={canvasRef} className={className} aria-hidden="true"
    style={{ position: 'absolute', inset: 0, pointerEvents: 'none', width: '100%', height: '100%' }} />
}
