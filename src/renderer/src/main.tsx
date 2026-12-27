import React from 'react'
import ReactDOM from 'react-dom/client'
import { getApi, initRemoteClient } from './api/client'
import { isPopout } from './popout'
import { getThemeById, applyTheme } from './themes'
import './styles/index.css'
import { registerUpdatePreparation } from './prepareUpdate'
import { loadFeatures } from './features'
import { dismissBootSplash } from './utils/bootSplash'

async function boot() {
  registerUpdatePreparation()
  // In a browser (no Electron preload), initialise the remote API client
  // using the token from the URL query string (?token=...).
  if (!window.sorcerer) {
    const params = new URLSearchParams(window.location.search)
    const token = params.get('token')
    if (!token) {
      dismissBootSplash()
      document.getElementById('root')!.innerHTML =
        '<div style="padding:2rem;font-family:var(--font-sans, system-ui);color:var(--text-secondary);background:var(--bg-root);min-height:100vh">' +
        '<h2>Remote Access</h2>' +
        '<p>Append <code>?token=YOUR_TOKEN</code> to the URL to connect.</p>' +
        '</div>'
      return
    }
    const baseUrl = window.location.origin
    await initRemoteClient(baseUrl, token)
  }

  // Popout windows get a minimal chrome-less view
  if (isPopout()) {
    dismissBootSplash()
    const [{ PopoutApp }] = await Promise.all([import('./PopoutApp'), loadFeatures()])
    ReactDOM.createRoot(document.getElementById('root')!).render(
      <React.StrictMode>
        <PopoutApp />
      </React.StrictMode>
    )
    return
  }

  // Apply persisted theme before first render to avoid color flash
  const [{ App }, themeId] = await Promise.all([
    import('./App'),
    getApi().settings.get('theme'),
    loadFeatures()
  ])
  applyTheme(getThemeById(themeId || 'default'))

  dismissBootSplash()
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

void boot().catch((error) => {
  dismissBootSplash()
  console.error('Sorcerer could not start:', error)
  const root = document.getElementById('root')!
  const message = document.createElement('p')
  message.textContent = 'Could not connect to Sorcerer. Please reopen the app or reload to try again.'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = 'Reload'
  retry.onclick = () => window.location.reload()
  root.replaceChildren(message, retry)
})
