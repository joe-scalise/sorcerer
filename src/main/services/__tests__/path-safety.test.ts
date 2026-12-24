import path from 'path'
import { describe, expect, it } from 'vitest'
import { isStrictChildPath, resolveDirectChildDir } from '../path-safety'

describe('isStrictChildPath', () => {
  const root = path.resolve(process.platform === 'win32' ? 'C:\\work\\workspaces' : '/work/workspaces')

  it('accepts direct and nested child paths inside root', () => {
    expect(isStrictChildPath(path.join(root, 'repo-1'), root)).toBe(true)
    expect(isStrictChildPath(path.join(root, 'repo-1', 'nested', 'dir'), root)).toBe(true)
  })

  it('rejects root itself, empty inputs, and relative dot segments', () => {
    expect(isStrictChildPath(root, root)).toBe(false)
    expect(isStrictChildPath('', root)).toBe(false)
    expect(isStrictChildPath(root, '')).toBe(false)
    expect(isStrictChildPath(path.join(root, '.'), root)).toBe(false)
    expect(isStrictChildPath(`${root}${path.sep}`, root)).toBe(false)
  })

  it('rejects parent traversal and sibling-prefix spoofing', () => {
    expect(isStrictChildPath(path.join(root, '..'), root)).toBe(false)
    expect(isStrictChildPath(path.join(root, '..', 'workspaces-evil'), root)).toBe(false)
    expect(isStrictChildPath(`${root}-evil${path.sep}child`, root)).toBe(false)
    expect(isStrictChildPath(`${root}-backup`, root)).toBe(false)
  })

  it('rejects null bytes', () => {
    expect(isStrictChildPath(`${path.join(root, 'child')}\0`, root)).toBe(false)
    expect(isStrictChildPath(path.join(root, 'child'), `${root}\0`)).toBe(false)
  })

  it.skipIf(process.platform !== 'win32')('matches Windows drive-letter casing case-insensitively', () => {
    expect(isStrictChildPath('c:\\WORK\\Workspaces\\child-a', 'C:\\work\\workspaces')).toBe(true)
    expect(isStrictChildPath('c:\\work\\workspaces', 'C:\\WORK\\WORKSPACES')).toBe(false)
    expect(isStrictChildPath('c:\\work\\workspaces-evil\\child-a', 'C:\\work\\workspaces')).toBe(false)
    expect(isStrictChildPath('D:\\work\\workspaces\\child-a', 'C:\\work\\workspaces')).toBe(false)
  })
})

describe('resolveDirectChildDir', () => {
  const root = path.resolve(process.platform === 'win32' ? 'C:\\work\\workspaces' : '/work/workspaces')

  it('resolves valid direct child directory names', () => {
    expect(resolveDirectChildDir(root, 'session-abc')).toBe(path.join(root, 'session-abc'))
    expect(resolveDirectChildDir(root, 'my.workspace_1')).toBe(path.join(root, 'my.workspace_1'))
  })

  it('rejects non-strings, empty, dot segments, path separators, and null bytes', () => {
    expect(resolveDirectChildDir(root, '' as string)).toBeNull()
    expect(resolveDirectChildDir(root, null as unknown as string)).toBeNull()
    expect(resolveDirectChildDir(root, undefined as unknown as string)).toBeNull()
    expect(resolveDirectChildDir(root, 123 as unknown as string)).toBeNull()
    expect(resolveDirectChildDir(root, '.')).toBeNull()
    expect(resolveDirectChildDir(root, '..')).toBeNull()
    expect(resolveDirectChildDir(root, 'a/b')).toBeNull()
    expect(resolveDirectChildDir(root, 'a\\b')).toBeNull()
    expect(resolveDirectChildDir(root, '../workspaces-evil')).toBeNull()
    expect(resolveDirectChildDir(root, 'child\0evil')).toBeNull()
    expect(resolveDirectChildDir(`${root}\0`, 'child')).toBeNull()
    expect(resolveDirectChildDir('', 'child')).toBeNull()
  })

  it.skipIf(process.platform !== 'win32')('rejects drive-relative names and preserves Windows case-insensitive root matching', () => {
    expect(resolveDirectChildDir('C:\\work\\workspaces', 'C:child')).toBeNull()
    expect(resolveDirectChildDir('C:\\work\\workspaces', 'D:child')).toBeNull()
    expect(resolveDirectChildDir('c:\\work\\workspaces', 'child-a')).toBe(path.resolve('c:\\work\\workspaces', 'child-a'))
  })
})
