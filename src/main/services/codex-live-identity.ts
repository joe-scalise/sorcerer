const threadMarker = /\b(?:codex resume(?:\s+--)?\s+|thread_id[:=]\s*|(?:Thread|Session) ID:\s*)([0-9a-fA-F-]{36})\b/g

export function extractCodexThreadIdFromOutput(output: string): string | null {
  const cleaned = output.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '').replace(/\r/g, '')
  let id: string | null = null
  for (const match of cleaned.matchAll(threadMarker)) id = match[1]
  return id
}

/** Inspect new output plus a small overlap for identifiers split across PTY chunks. */
export class CodexLiveIdentityCapture {
  private tail = ''
  private candidate: string | null = null
  private captured: string | null = null
  private checking = false
  private retryAt = 0
  private stopped = false

  constructor(
    private readonly validate: (id: string) => Promise<boolean>,
    private readonly persist: (id: string) => void,
    private readonly onError: (error: unknown) => void
  ) {}

  append(chunk: string): void {
    const text = this.tail + chunk
    this.tail = text.slice(-256)
    const id = extractCodexThreadIdFromOutput(text)
    if (id && id !== this.candidate) {
      this.candidate = id
      this.retryAt = 0
    }
    void this.check()
  }

  stop(): void {
    this.stopped = true
  }

  private async check(): Promise<void> {
    const id = this.candidate
    if (this.stopped || this.checking || !id || id === this.captured || Date.now() < this.retryAt) return
    this.checking = true
    try {
      const valid = await this.validate(id)
      if (valid && !this.stopped && id === this.candidate) {
        this.persist(id)
        this.captured = id
      }
    } catch (error) {
      this.onError(error)
    } finally {
      this.checking = false
      if (this.candidate !== id) void this.check()
      else this.retryAt = Date.now() + 1000
    }
  }
}
