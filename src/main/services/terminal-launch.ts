import type { PTYService } from './pty-service'

// Save the identity and running state as soon as the native PID is available,
// before its output or exit can be delivered. A failed save must stop the PTY.
export async function persistTerminalLaunch<T>(pty: PTYService, id: string, persist: () => T): Promise<T> {
  try {
    return persist()
  } catch (error) {
    try { await pty.killSessionAndWait(id) } catch (stopError) {
      throw new AggregateError([error, stopError], 'Failed to record the terminal launch and confirm its shutdown.')
    }
    throw error
  }
}
