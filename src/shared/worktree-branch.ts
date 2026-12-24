/** Git refs cannot contain spaces. Keep project folders and displayed session names intact. */
export function worktreeBranchName(projectPath: string, sessionName: string): string {
  // A remote browser may be running on a different OS from the repository.
  const folder = projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  return `${folder}/${sessionName}`.replace(/ +/g, '-')
}

function normalizeLocalPath(value: string): string {
  const slashes = value.replace(/\\/g, '/')
  if (/^[a-zA-Z]:\/+$/.test(slashes)) {
    return `${slashes[0].toLowerCase()}:/`
  }
  if (/^\/+$/.test(slashes)) {
    return '/'
  }
  const trimmed = slashes.replace(/\/+$/, '')
  return /^[a-zA-Z]:\//.test(trimmed) ? trimmed.toLowerCase() : trimmed
}

/** Compare two filesystem paths across Windows/POSIX without importing Node `path`. */
export function sameLocalPath(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  return normalizeLocalPath(a) === normalizeLocalPath(b)
}
