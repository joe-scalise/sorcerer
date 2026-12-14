import { useRef, useEffect } from 'react'

interface ParticleCanvasProps {
  /** Number of particles (default: scaled to container area) */
  count?: number
  /** Particle color — defaults to CSS --accent, updates on theme change */
  color?: string
  /** Brightness multiplier for particle opacity (0–1, default: 1) */
  brightness?: number
  className?: string
}

export function ParticleCanvas({ count, color, brightness = 1, className }: ParticleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const brightnessRef = useRef(brightness)
  brightnessRef.current = brightness

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf: number
    let width = 0
    let height = 0
    let particles: Particle[] = []
    const getThemeColor = () =>
      getComputedStyle(canvas).getPropertyValue('--accent').trim() ||
      getComputedStyle(canvas).getPropertyValue('--text-primary').trim() ||
      getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim() ||
      'currentColor'
    let activeColor = color || getThemeColor()

    // Re-read --accent when the theme changes
    const onThemeChange = () => {
      if (!color) {
        activeColor = getThemeColor()
      }
    }
    window.addEventListener('sorcerer:themeChange', onThemeChange)

    function resize() {
      const rect = canvas!.getBoundingClientRect()
      width = rect.width
      height = rect.height
      const dpr = window.devicePixelRatio || 1
      canvas!.width = rect.width * dpr
      canvas!.height = rect.height * dpr
      ctx!.scale(dpr, dpr)
    }

    class Particle {
      x = 0; y = 0; size = 0; speedY = 0; drift = 0
      opacity = 0; maxOpacity = 0; fadeIn = true
      life = 0; maxLife = 0; wobbleSpeed = 0; wobbleAmp = 0

      reset() {
        this.x = Math.random() * width
        this.y = height + Math.random() * 60
        this.size = Math.random() * 1.5 + 0.4
        this.speedY = -(Math.random() * 0.4 + 0.1)
        this.drift = (Math.random() - 0.5) * 0.2
        this.opacity = 0
        this.maxOpacity = Math.random() * 0.4 + 0.1
        this.fadeIn = true
        this.life = 0
        this.maxLife = Math.random() * 500 + 250
        this.wobbleSpeed = Math.random() * 0.02 + 0.005
        this.wobbleAmp = Math.random() * 15 + 8
      }

      update() {
        this.life++
        this.y += this.speedY
        this.x += this.drift + Math.sin(this.life * this.wobbleSpeed) * 0.2
        if (this.fadeIn && this.opacity < this.maxOpacity) {
          this.opacity += 0.004
          if (this.opacity >= this.maxOpacity) this.fadeIn = false
        }
        if (this.life > this.maxLife * 0.7) {
          this.opacity -= 0.002
        }
        if (this.opacity <= 0 || this.y < -10) this.reset()
      }

      draw(ctx: CanvasRenderingContext2D) {
        const b = brightnessRef.current
        ctx.save()
        ctx.globalAlpha = Math.max(0, this.opacity * b)
        ctx.fillStyle = activeColor
        ctx.shadowColor = activeColor
        ctx.shadowBlur = this.size * 3 * b
        ctx.beginPath()
        ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }

    function init() {
      resize()
      const area = width * height
      const n = count ?? Math.max(8, Math.floor(area / 12000))
      particles = []
      for (let i = 0; i < n; i++) {
        const p = new Particle()
        p.reset()
        // Scatter initial positions across the canvas
        p.y = Math.random() * height
        p.life = Math.random() * p.maxLife * 0.5
        p.opacity = p.maxOpacity * 0.5
        p.fadeIn = false
        particles.push(p)
      }
    }

    function animate() {
      ctx!.clearRect(0, 0, width, height)
      for (const p of particles) {
        p.update()
        p.draw(ctx!)
      }
      raf = requestAnimationFrame(animate)
    }

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    function syncAnimation() {
      cancelAnimationFrame(raf)
      if (motion.matches || document.hidden) ctx!.clearRect(0, 0, width, height)
      else animate()
    }
    init()
    syncAnimation()
    motion.addEventListener('change', syncAnimation)
    document.addEventListener('visibilitychange', syncAnimation)

    const ro = new ResizeObserver(() => {
      resize()
    })
    ro.observe(canvas)

    return () => {
      cancelAnimationFrame(raf)
      motion.removeEventListener('change', syncAnimation)
      document.removeEventListener('visibilitychange', syncAnimation)
      ro.disconnect()
      window.removeEventListener('sorcerer:themeChange', onThemeChange)
    }
  }, [count, color])

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', width: '100%', height: '100%' }}
    />
  )
}
