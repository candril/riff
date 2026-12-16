/**
 * The review's opencode session (spec 121): the one the reader chose for
 * the review key, kept in the key's opencode.json. riff never links one on
 * its own; on load and refresh it connects the stored choice afresh. A
 * choice is forgotten only when opencode's server answers that the session
 * is gone or archived, so the next `/opencode` asks again; a server that
 * does not answer (down, restarting, riff started first, a slow probe)
 * keeps the choice, is reported unreachable and is tried again.
 */

import type { CardoSession } from "../../providers/opencode/cardo"
import { connectLinkedSession, type LinkState } from "../../providers/opencode/transport-server"
import type { OpencodeTransport } from "../../providers/opencode/transport"
import { clearOpencodeLink, loadOpencodeLink, saveOpencodeLink } from "../../storage/opencode-link"
import { outlivedByReply, type StateEvidence } from "./evidence"
import type { AgentThread } from "./types"

export interface OpencodeLinkDeps {
  /** The session chosen for the review key, or null for none yet. */
  load?: (source: string) => Promise<CardoSession | null>
  /**
   * The transport to the session, which reports through `onState` whether its
   * server answers; "gone" when a server said the session is not there or is
   * archived; null when there is no server to even try, which is retried.
   */
  connect?: (session: CardoSession, onState: (state: LinkState) => void) => Promise<OpencodeTransport | "gone" | null>
  save?: (source: string, session: CardoSession) => Promise<unknown>
  clear?: (source: string) => Promise<unknown>
  /** Gates the `/opencode` completion and route; `session` is where to ask for its title. */
  setLinkedSession: (sessionId: string | null, session?: CardoSession) => void
  /** The threads as loaded, so one sent before a restart is matched to its subagent again. */
  threads: () => readonly (AgentThread & { stateAt?: string })[]
  /** Starts following a fresh transport's events; returns what stops it. */
  follow: (transport: OpencodeTransport) => () => void
  /** Each change of whether the linked session's server answers. */
  reachability?: (reachable: boolean) => void
  /** Something the reader should know went wrong, such as a choice that could not be stored. */
  warn?: (message: string) => void
  /** How long before a link with no server to try is tried again; doubles to 30 seconds. */
  retryMs?: number
}

/**
 * What a thread waiting on opencode tells the transport after a restart: a
 * reply from opencode since its state was stored answered it, whatever the
 * state says; else riff's last prompt is read back from the session from the
 * reviewer's last message on.
 */
export function followOptions(thread: Pick<AgentThread, "messages"> & Partial<Pick<StateEvidence, "state" | "stateAt">>): { answered: boolean; since?: number } {
  if (outlivedByReply({ state: thread.state ?? "queued", stateAt: thread.stateAt, messages: thread.messages })) return { answered: true }
  const asked = thread.messages.findLast((message) => message.author === "you")
  const since = asked ? Date.parse(asked.at) : NaN
  return Number.isNaN(since) ? { answered: false } : { answered: false, since }
}

export type OpencodeLink = ReturnType<typeof createOpencodeLink>

const MAX_RETRY_MS = 30_000

export function createOpencodeLink(deps: OpencodeLinkDeps) {
  const load = deps.load ?? loadOpencodeLink
  const connect = deps.connect ?? ((session: CardoSession, onState: (state: LinkState) => void) => connectLinkedSession(session, { onState }))
  const save = deps.save ?? saveOpencodeLink
  const clear = deps.clear ?? clearOpencodeLink
  let current: { sessionID: string; source: string; transport: OpencodeTransport; stop: () => void; followed: Set<string> } | null = null
  // A later call wins over an earlier one still out, as after a switch to another review.
  let generation = 0
  /** A stored choice with no server to try yet: linked by id, connected by the retry. */
  let pending: { source: string; session: CardoSession; timer: ReturnType<typeof setTimeout> | null; delay: number } | null = null
  let reachable = true

  function report(next: boolean) {
    if (next === reachable) return
    reachable = next
    deps.reachability?.(next)
  }

  function cancelPending() {
    if (pending?.timer) clearTimeout(pending.timer)
    pending = null
  }

  function drop() {
    cancelPending()
    current?.stop()
    current?.transport.close()
    current = null
  }

  /** Each thread waiting on opencode, followed once per transport. */
  function followWaiting() {
    if (!current) return
    for (const thread of deps.threads()) {
      if (thread.state !== "queued" && thread.state !== "working") continue
      if (current.followed.has(thread.id)) continue
      current.followed.add(thread.id)
      current.transport.follow(thread.id, followOptions(thread))
    }
  }

  function take(source: string, session: CardoSession, transport: OpencodeTransport) {
    current = { sessionID: session.sessionID, source, transport, stop: deps.follow(transport), followed: new Set() }
    deps.setLinkedSession(session.sessionID, session)
    report(transport.state?.() !== "unreachable")
    followWaiting()
  }

  /** What the transport for `asked` reports: reachability shown, a session gone forgotten. */
  function stateOf(asked: () => boolean, source: string) {
    return (state: LinkState) => {
      if (!asked()) return
      if (state === "gone") void forget(source)
      else report(state === "reachable")
    }
  }

  /** One connection, whose reports count only while it is the link's. */
  async function connectOne(session: CardoSession, source: string): Promise<OpencodeTransport | "gone" | null> {
    let made: OpencodeTransport | null = null
    const transport = await connect(session, stateOf(() => made !== null && current?.transport === made, source)).catch(() => null)
    if (transport && transport !== "gone") made = transport
    return transport
  }

  /** The session connected, or kept linked by id and tried again later when there is no server to try. */
  async function attach(asked: number, source: string, session: CardoSession, delay: number): Promise<void> {
    const transport = await connectOne(session, source)
    if (asked !== generation) {
      if (transport && transport !== "gone") transport.close()
      return
    }
    drop()
    if (transport === "gone") {
      await clear(source).catch(() => {})
      deps.setLinkedSession(null)
      report(true)
      return
    }
    if (!transport) {
      deps.setLinkedSession(session.sessionID, session)
      report(false)
      const retryIn = Math.min(delay, MAX_RETRY_MS)
      pending = { source, session, delay: retryIn * 2, timer: null }
      const waiting = pending
      waiting.timer = setTimeout(() => {
        if (pending !== waiting) return
        waiting.timer = null
        void attach(generation, source, session, waiting.delay)
      }, retryIn)
      waiting.timer.unref?.()
      return
    }
    take(source, session, transport)
  }

  async function forget(source: string): Promise<void> {
    generation++
    drop()
    deps.setLinkedSession(null)
    report(true)
    await clear(source).catch(() => {})
  }

  return {
    transport: () => current?.transport ?? null,
    /**
     * The threads as loaded now, followed where waiting and not yet followed:
     * the link can connect before the threads are read, and would follow none.
     */
    followWaiting,
    /** The linked session's id, or null; linked while its server is unreachable too. */
    sessionID: () => current?.sessionID ?? pending?.session.sessionID ?? null,
    /** Whether the linked session's server answers. */
    reachable: () => (current ? current.transport.state?.() !== "unreachable" : pending === null),
    /**
     * On load and refresh: the stored choice for `source`, connected afresh,
     * so a refresh after opencode restarted on another port finds it there;
     * nothing stored is nothing linked.
     */
    async restore(source: string): Promise<void> {
      const asked = ++generation
      const chosen = await load(source).catch(() => null)
      if (asked !== generation) return
      if (!chosen) {
        drop()
        deps.setLinkedSession(null)
        report(true)
        return
      }
      await attach(asked, source, chosen, deps.retryMs ?? 2000)
    },
    /**
     * The session the reader picked or riff just started, linked and stored
     * as the key's choice. False when a server says it is not there, or there
     * is no server to ask; one that does not answer now is linked and retried.
     */
    async choose(source: string, session: CardoSession): Promise<boolean> {
      const asked = ++generation
      const transport = await connectOne(session, source)
      if (asked !== generation) {
        if (transport && transport !== "gone") transport.close()
        return false
      }
      if (!transport || transport === "gone") return false
      drop()
      // Linked for now either way; a choice that cannot be kept is said, since the next start would ask again.
      await save(source, session).catch((error: unknown) =>
        deps.warn?.(`could not keep the opencode session for this review: ${error instanceof Error ? error.message : String(error)}`)
      )
      take(source, session, transport)
      return true
    },
    /** A server answered that the linked session is gone: unlinked and its choice cleared, so the next `/opencode` asks. */
    forget,
    close() {
      generation++
      drop()
      deps.setLinkedSession(null)
    },
  }
}
