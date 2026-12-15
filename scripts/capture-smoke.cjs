const { setTimeout: delay } = require('node:timers/promises')

// A hidden window can have a populated DOM before the compositor paints it.
// Require some visible contrast against the first pixel, even on a dark theme.
function hasContent(image) {
  if (image.isEmpty()) return false
  const pixels = image.toBitmap()
  let different = 0
  for (let i = 4; i < pixels.length; i += 4) {
    if (pixels[i + 3] === 0) continue
    if (Math.abs(pixels[i] - pixels[0]) > 32 ||
        Math.abs(pixels[i + 1] - pixels[1]) > 32 ||
        Math.abs(pixels[i + 2] - pixels[2]) > 32) {
      if (++different >= 128) return true
    }
  }
  return false
}

// The center pane can be fully painted while the sidebar is still fading in.
// Only wait on the entrance animation, never on looping activity indicators.
const sidebarReady = `(() => {
  const sidebar = document.querySelector('.sidebar')
  if (!sidebar || sidebar.getAnimations({ subtree: true }).some(animation =>
    animation.animationName === 'fade-slide-in' && animation.playState !== 'finished'
  )) return false
  return ['.titlebar-text', '.sidebar-toggle-btn', '.projects-header .section-label',
    '.projects-header [aria-label="Add project"]', '.sidebar-footer'].every(selector => {
      const element = sidebar.querySelector(selector)
      return element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    })
})()`

async function captureSmoke(contents, attempts = 20) {
  let captures = 0
  for (let i = 0; i < attempts; i++) {
    if (i) await delay(200)
    if (!await contents.executeJavaScript(sidebarReady)) continue
    captures++
    const image = await contents.capturePage()
    if (hasContent(image)) return image
  }
  if (!captures) throw new Error(`Sidebar controls did not become visible after ${attempts} checks`)
  throw new Error(`Application screenshot remained blank after ${captures} captures`)
}

module.exports = { captureSmoke }
