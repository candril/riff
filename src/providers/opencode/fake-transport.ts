import type { OpencodeEvent, OpencodeTransport } from "./transport"

/**
 * An opencode transport for tests: it records what riff sends and lets the
 * test play the session's side with `emit`.
 */
export interface FakeTransport extends OpencodeTransport {
  readonly sent: { threadId: string; prompt: string }[]
  readonly leadMessages: string[]
  readonly followed: string[]
  readonly followOptions: { threadId: string; answered?: boolean; since?: number }[]
  readonly interrupted: string[]
  readonly sessions: Set<string>
  /** When set, `send` and `sendLead` reject with it. */
  failSend: Error | null
  /** When set, the server does not answer: `probe` says so and `exists` is false. */
  unreachable: boolean
  closed: boolean
  emit(event: OpencodeEvent): void
}

export function createFakeTransport(sessions: Iterable<string> = []): FakeTransport {
  const listeners = new Set<(event: OpencodeEvent) => void>()
  const fake: FakeTransport = {
    sent: [],
    leadMessages: [],
    followed: [],
    followOptions: [],
    interrupted: [],
    sessions: new Set(sessions),
    failSend: null,
    closed: false,

    unreachable: false,

    async exists(sessionId) {
      return !fake.unreachable && fake.sessions.has(sessionId)
    },
    async probe(sessionId) {
      if (fake.unreachable) return "unreachable"
      return fake.sessions.has(sessionId) ? "exists" : "gone"
    },
    state() {
      return fake.unreachable ? "unreachable" : "reachable"
    },
    async send(threadId, prompt) {
      if (fake.failSend) throw fake.failSend
      fake.sent.push({ threadId, prompt })
      fake.emit({ kind: "queued", threadId })
    },
    async sendLead(text) {
      if (fake.failSend) throw fake.failSend
      fake.leadMessages.push(text)
    },
    follow(threadId, options) {
      fake.followed.push(threadId)
      fake.followOptions.push({ threadId, ...options })
    },
    async interrupt(threadId) {
      fake.interrupted.push(threadId)
    },
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close() {
      fake.closed = true
      listeners.clear()
    },
    emit(event) {
      for (const listener of [...listeners]) listener(event)
    },
  }
  return fake
}
