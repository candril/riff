/**
 * The review's opencode session (spec 121): the one the reader chose for
 * the review key, kept in the key's opencode.json. riff never links one on
 * its own; on load and refresh it reconnects the stored choice, and a choice
 * whose session is gone or archived is forgotten, so the next `/opencode`
 * asks again. A read of the session through opencode's server proves it is
 * there, and only then does riff offer and deliver `/opencode`.
 */

import type { CardoSession } from "../../providers/opencode/cardo"
import { connectLinkedSession } from "../../providers/opencode/transport-server"
import type { OpencodeTransport } from "../../providers/opencode/transport"
import { clearOpencodeLink, loadOpencodeLink, saveOpencodeLink } from "../../storage/opencode-link"
import { outlivedByReply, type StateEvidence } from "./evidence"
import type { AgentThread } from "./types"

export interface OpencodeLinkDeps {
  /** The session chosen for the review key, or null for none yet. */
  load?: (source: string) => Promise<CardoSession | null>
  /** Null when the server is down, or the session gone or archived. */
  connect?: (session: CardoSession) => Promise<OpencodeTransport | null>
  save?: (source: string, session: CardoSession) => Promise<unknown>
  clear?: (source: string) => Promise<unknown>
  /** Gates the `/opencode` completion and route. */
  setLinkedSession: (sessionId: string | null) => void
  /** The threads as loaded, so one sent before a restart is matched to its subagent again. */
  threads: () => readonly (AgentThread & { stateAt?: string })[]
  /** Starts following a fresh transport's events; returns what stops it. */
  follow: (transport: OpencodeTransport) => () => void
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

export function createOpencodeLink(deps: OpencodeLinkDeps) {
  const load = deps.load ?? loadOpencodeLink
  const connect = deps.connect ?? ((session: CardoSession) => connectLinkedSession(session))
  const save = deps.save ?? saveOpencodeLink
  const clear = deps.clear ?? clearOpencodeLink
  let current: { sessionID: string; source: string; transport: OpencodeTransport; stop: () => void; followed: Set<string> } | null = null
  // A later call wins over an earlier one still out, as after a switch to another review.
  let generation = 0

  function drop() {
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
    deps.setLinkedSession(session.sessionID)
    followWaiting()
  }

  return {
    transport: () => current?.transport ?? null,
    /**
     * The threads as loaded now, followed where waiting and not yet followed:
     * the link can connect before the threads are read, and would follow none.
     */
    followWaiting,
    /** The linked session's id, or null. */
    sessionID: () => current?.sessionID ?? null,
    /** On load and refresh: the stored choice for `source`, connected again; nothing stored is nothing linked. */
    async restore(source: string): Promise<void> {
      const asked = ++generation
      const chosen = await load(source).catch(() => null)
      if (asked !== generation) return
      if (!chosen) {
        drop()
        deps.setLinkedSession(null)
        return
      }
      // The same session: the open stream stays, and a gone session shows on the next send.
      if (current && current.source === source && current.sessionID === chosen.sessionID) return
      const transport = await connect(chosen).catch(() => null)
      if (asked !== generation) {
        transport?.close()
        return
      }
      drop()
      if (!transport) {
        await clear(source).catch(() => {})
        deps.setLinkedSession(null)
        return
      }
      take(source, chosen, transport)
    },
    /** The session the reader picked or riff just started, linked and stored as the key's choice. False when it cannot be reached. */
    async choose(source: string, session: CardoSession): Promise<boolean> {
      const asked = ++generation
      const transport = await connect(session).catch(() => null)
      if (asked !== generation) {
        transport?.close()
        return false
      }
      if (!transport) return false
      drop()
      await save(source, session).catch(() => {})
      take(source, session, transport)
      return true
    },
    /** The linked session is gone: unlinked and its choice cleared, so the next `/opencode` asks. */
    async forget(source: string): Promise<void> {
      generation++
      drop()
      deps.setLinkedSession(null)
      await clear(source).catch(() => {})
    },
    close() {
      generation++
      drop()
      deps.setLinkedSession(null)
    },
  }
}
