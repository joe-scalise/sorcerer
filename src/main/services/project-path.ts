import path from 'path'

// Git and the OS can spell the same Windows checkout differently.
export function projectPathKey(folder: string): string {
  const resolved = path.resolve(folder)
  return process.platform === 'win32' ? path.toNamespacedPath(resolved).toLowerCase() : resolved
}
