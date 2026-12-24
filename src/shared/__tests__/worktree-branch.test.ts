import { describe, expect, it } from 'vitest'
import { sameLocalPath } from '../worktree-branch'

describe('sameLocalPath', () => {
  it('returns false when either path is missing or empty', () => {
    expect(sameLocalPath(undefined, '/repo')).toBe(false)
    expect(sameLocalPath('/repo', null)).toBe(false)
    expect(sameLocalPath('', '')).toBe(false)
    expect(sameLocalPath(null, undefined)).toBe(false)
  })

  it('matches Windows drive paths regardless of drive case, path case, slashes, or trailing slashes', () => {
    expect(sameLocalPath('C:\\Users\\joe\\dev\\flow-budget', 'c:/users/joe/dev/flow-budget/')).toBe(true)
    expect(sameLocalPath('D:/Repos/App\\\\', 'd:\\repos\\app')).toBe(true)
    expect(sameLocalPath('C:\\', 'c:/')).toBe(true)
    expect(sameLocalPath('C:///', 'c:\\\\')).toBe(true)
  })

  it('normalizes POSIX slashes and trailing slashes while preserving case sensitivity', () => {
    expect(sameLocalPath('/Users/joe/repo/', '/Users/joe/repo')).toBe(true)
    expect(sameLocalPath('/', '///')).toBe(true)
    expect(sameLocalPath('/Users/joe/Repo', '/Users/joe/repo')).toBe(false)
  })

  it('distinguishes separate worktrees and sibling directories from the main repo', () => {
    expect(sameLocalPath('C:\\Users\\joe\\dev\\flow-budget', 'C:\\Users\\joe\\.ao\\data\\worktrees\\flow-budget\\flow-budget-1')).toBe(false)
    expect(sameLocalPath('C:\\dev\\app', 'C:\\dev\\app-copy')).toBe(false)
    expect(sameLocalPath('/repo', '/repo-worktree')).toBe(false)
  })
})
