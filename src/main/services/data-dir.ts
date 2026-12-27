import os from 'os'
import path from 'path'

export function hasCustomSorcererDataDir(): boolean {
  return Boolean(process.env.SORCERER_DATA_DIR?.trim())
}

/**
 * Resolve the Sorcerer data root directory.
 * Always calls `os.homedir()` dynamically (never cached at module load) so
 * smoke tests that monkey-patch `os.homedir` continue to work.
 */
export function getSorcererDataDir(): string {
  const override = process.env.SORCERER_DATA_DIR?.trim()
  if (override) {
    return path.resolve(override)
  }
  return path.join(os.homedir(), '.sorcerer')
}
