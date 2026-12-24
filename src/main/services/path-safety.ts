import path from 'path'

function normalizeForPlatform(resolved: string): string {
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isStrictChildPath(targetPath: string, rootDir: string): boolean {
  if (
    typeof targetPath !== 'string' ||
    typeof rootDir !== 'string' ||
    !targetPath ||
    !rootDir ||
    targetPath.includes('\0') ||
    rootDir.includes('\0')
  ) {
    return false
  }
  const resolvedRoot = normalizeForPlatform(path.resolve(rootDir))
  const resolvedTarget = normalizeForPlatform(path.resolve(targetPath))
  const rel = path.relative(resolvedRoot, resolvedTarget)
  return (
    rel !== '' &&
    rel !== '.' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  )
}

export function resolveDirectChildDir(rootDir: string, dirName: string): string | null {
  if (
    typeof rootDir !== 'string' ||
    !rootDir ||
    rootDir.includes('\0') ||
    typeof dirName !== 'string' ||
    !dirName ||
    dirName === '.' ||
    dirName === '..' ||
    /[\\/\0]/.test(dirName)
  ) {
    return null
  }
  const resolvedRoot = path.resolve(rootDir)
  const candidate = path.resolve(resolvedRoot, dirName)
  if (!isStrictChildPath(candidate, resolvedRoot)) return null
  if (normalizeForPlatform(path.dirname(candidate)) !== normalizeForPlatform(resolvedRoot)) {
    return null
  }
  if (normalizeForPlatform(path.basename(candidate)) !== normalizeForPlatform(dirName)) {
    return null
  }
  return candidate
}
