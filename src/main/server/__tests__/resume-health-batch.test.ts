import { expect, it, vi } from 'vitest'
import { getSessionResumeHealth, getSessionResumeHealthBatch } from '../../ipc/shared-handlers'
import { MAX_RESUME_HEALTH_BATCH } from '../../../shared/resume-health'

function fixture() {
  const sessions = Array.from({ length: 80 }, (_, n) => ({
    id: String(n), status: 'idle', type: 'session', provider: 'claude', worktree_path: process.cwd()
  }))
  const db = {
    listSessions: vi.fn(() => sessions),
    getSession: vi.fn((id: string) => sessions.find(row => row.id === id))
  }
  const services = { db } as unknown as Parameters<typeof getSessionResumeHealthBatch>[0]
  return { db, sessions, services }
}

it('checks 80 direct sessions using one directory index and revalidates on single reads', async () => {
  const { db, sessions, services } = fixture()
  const results = await getSessionResumeHealthBatch(services, sessions.map(session => session.id))
  expect(results).toHaveLength(80)
  expect(results.every(health => health?.canResume === false)).toBe(true)
  expect(db.listSessions).toHaveBeenCalledTimes(1)
  sessions.splice(1)
  expect((await getSessionResumeHealth(services, '0')).canResume).toBe(true)
  expect(db.listSessions).toHaveBeenCalledTimes(2)
})

it('includes matching siblings outside the batch and excludes other providers, terminals and archived siblings', async () => {
  const { services, sessions } = fixture()
  sessions.splice(6)
  sessions[1].provider = 'gemini'
  sessions[2].type = 'quick-terminal'
  sessions[3].status = 'archived'
  sessions[4].status = 'deleted'
  sessions[5].worktree_path = process.cwd().toUpperCase().replaceAll('\\', '/')
  const [missing, direct, deprecated, terminal] = await getSessionResumeHealthBatch(services, ['missing', '0', '1', '2'])
  expect(missing?.reason).toBe('Session not found.')
  expect(direct?.canResume).toBe(false)
  expect(deprecated).toMatchObject({ canResume: false, level: 'warning', deprecated: true })
  expect(terminal?.canResume).toBe(true)
  sessions.pop()
  const [alone, archived] = await getSessionResumeHealthBatch(services, ['0', '3'])
  expect(alone?.canResume).toBe(true)
  expect(archived?.canResume).toBe(false)
})

it('rejects invalid and oversized lists before touching storage', async () => {
  const { services, db } = fixture()
  for (const ids of [null, '0', [], [1], [' '], ['x'.repeat(257)], ['a', 'a'], new Array(1),
    Array.from({ length: MAX_RESUME_HEALTH_BATCH + 1 }, (_, n) => String(n))]) {
    await expect(getSessionResumeHealthBatch(services, ids)).rejects.toThrow('Invalid resume health batch')
  }
  expect(db.getSession).not.toHaveBeenCalled()
  expect(db.listSessions).not.toHaveBeenCalled()
})

it('isolates one provider failure and yields after four synchronous checks', async () => {
  const { services, db } = fixture()
  db.getSession.mockImplementationOnce(() => { throw new Error('unavailable') })
  const results = getSessionResumeHealthBatch(services, ['0', '1', '2', '3', '4'])
  await Promise.resolve()
  expect(db.getSession).toHaveBeenCalledTimes(4)
  const values = await results
  expect(values[0]).toBeNull()
  expect(values[4]?.canResume).toBe(false)
})
