const isMac = /Mac/i.test(navigator.platform)

export const settingsShortcut = isMac ? 'Cmd+,' : 'Ctrl+,'

export function sidebarDialogShortcut(event: KeyboardEvent) {
  if (event.altKey || event.shiftKey) return
  if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'n') return 'new-session'
  if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'p') return 'add-project'
  if (event.key === ',' && event.ctrlKey === !isMac && event.metaKey === isMac) return 'settings'
}
