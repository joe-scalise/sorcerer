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

async function captureSmoke(contents, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    if (i) await delay(200)
    const image = await contents.capturePage()
    if (hasContent(image)) return image
  }
  throw new Error(`Application screenshot remained blank after ${attempts} captures`)
}

module.exports = { captureSmoke }
