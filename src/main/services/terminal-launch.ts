import type { PTYService } from './pty-service'

// Save the identity and running state in the same turn as the native spawn,
// before its output or exit can be delivered. A failed save must stop the PTY.
export async function persistTerminalLaunch(pty: PTYService, id: string, persist: () => void): Promise<void> {
  try {
    persist()
  } catch (error) {
    try { await pty.killSessionAndWait(id) } catch (stopError) {
      throw new AggregateError([error, stopError], 'Failed to record the terminal launch and confirm its shutdown.')
    }
    throw error
  }
}
