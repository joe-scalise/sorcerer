import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getSorcererDataDir, hasCustomSorcererDataDir } from '../data-dir'
import { DatabaseService } from '../database-service'

const originalEnv = process.env.SORCERER_DATA_DIR
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  if (originalEnv === undefined) {
    delete process.env.SORCERER_DATA_DIR
  } else {
    process.env.SORCERER_DATA_DIR = originalEnv
  }
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('data-dir', () => {
  it('defaults to ~/.sorcerer when SORCERER_DATA_DIR is unset or whitespace-only', () => {
    delete process.env.SORCERER_DATA_DIR
    expect(hasCustomSorcererDataDir()).toBe(false)
    expect(getSorcererDataDir()).toBe(path.join(os.homedir(), '.sorcerer'))

    process.env.SORCERER_DATA_DIR = '   '
    expect(hasCustomSorcererDataDir()).toBe(false)
    expect(getSorcererDataDir()).toBe(path.join(os.homedir(), '.sorcerer'))
  })

  it('calls os.homedir() dynamically instead of caching at module load', () => {
    delete process.env.SORCERER_DATA_DIR
    const spy = vi.spyOn(os, 'homedir')
    const fakeHomeA = path.join(os.tmpdir(), 'sorcerer-home-a')
    const fakeHomeB = path.join(os.tmpdir(), 'sorcerer-home-b')

    spy.mockReturnValue(fakeHomeA)
    expect(getSorcererDataDir()).toBe(path.join(fakeHomeA, '.sorcerer'))

    spy.mockReturnValue(fakeHomeB)
    expect(getSorcererDataDir()).toBe(path.join(fakeHomeB, '.sorcerer'))
  })

  it('resolves custom SORCERER_DATA_DIR paths and reports hasCustomSorcererDataDir', () => {
    const relativeTarget = path.join('.', 'tmp-sorcerer-isolated-data')
    process.env.SORCERER_DATA_DIR = `  ${relativeTarget}  `
    expect(hasCustomSorcererDataDir()).toBe(true)
    expect(getSorcererDataDir()).toBe(path.resolve(relativeTarget))
  })

  it('persists DatabaseService sorcerer.db strictly inside SORCERER_DATA_DIR', async () => {
    const fakeHome = makeTempDir('sorcerer-fake-home-')
    const customDir = makeTempDir('sorcerer-custom-data-')
    const spy = vi.spyOn(os, 'homedir').mockReturnValue(fakeHome)
    process.env.SORCERER_DATA_DIR = customDir

    const db = new DatabaseService()
    await db.ensureReady()
    db.setSetting('isolationCheck', 'ok')
    db.flush()

    expect(fs.existsSync(path.join(customDir, 'sorcerer.db'))).toBe(true)
    expect(fs.existsSync(path.join(fakeHome, '.sorcerer'))).toBe(false)
    db.close()

    const reloaded = new DatabaseService()
    await reloaded.ensureReady()
    expect(reloaded.getSetting('isolationCheck')).toBe('ok')
    reloaded.close()
    spy.mockRestore()
  })
})
