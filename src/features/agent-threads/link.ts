/**
 * The PR's opencode session (spec 121), looked up on load and on refresh,
 * never on a timer: cardo names it, a read of it through opencode's server
 * proves it is there, and only then does riff offer and deliver `/opencode`.
 */

import { sessionFor, type CardoSession } from "../../providers/opencode/cardo"
import { connectLinkedSession } from "../../providers/opencode/transport-server"
import type { OpencodeTransport } from "../../providers/opencode/transport"
import { saveOpencodeLink } from "../../storage/opencode-link"
import type { AgentThread } from "./types"

export interface OpencodeLinkDeps {
  lookup?: (prUrl: string) => Promise<CardoSession | null>
  connect?: (session: CardoSession) => Promise<OpencodeTransport | null>
  save?: (source: string, session: CardoSession) => Promise<unknown>
  /** Gates the `/opencode` completion and route. */
  setLinkedSession: (sessionId: string | null) => void
  /** The threads as loaded, so one sent before a restart is matched to its subagent again. */
  threads: () => readonly AgentThread[]
  /** Starts following a fresh transport's events; returns what stops it. */
  follow: (transport: OpencodeTransport) => () => void
}

export type OpencodeLink = ReturnType<typeof createOpencodeLink>

export function createOpencodeLink(deps: OpencodeLinkDeps) {
  const lookup = deps.lookup ?? ((prUrl: string) => sessionFor(prUrl))
  const connect = deps.connect ?? ((session: CardoSession) => connectLinkedSession(session))
  const save = deps.save ?? saveOpencodeLink
  let current: { sessionID: string; transport: OpencodeTransport; stop: () => void } | null = null
  // A later lookup wins over an earlier one still out, as after a switch to another PR.
  let generation = 0

  function drop() {
    current?.stop()
    current?.transport.close()
    current = null
  }

  return {
    transport: () => current?.transport ?? null,
    /** Looks the session up for the PR at `prUrl`, or unlinks for no PR. */
    async relink(source: string, prUrl: string | null): Promise<void> {
      const asked = ++generation
      const session = prUrl ? await lookup(prUrl).catch(() => null) : null
      if (asked !== generation) return
      if (current && session && current.sessionID === session.sessionID) {
        // The same session: the open stream stays, and a gone session shows as a failed send.
        void save(source, session).catch(() => {})
        return
      }
      const transport = session ? await connect(session).catch(() => null) : null
      if (asked !== generation) {
        transport?.close()
        return
      }
      drop()
      if (!session || !transport) {
        deps.setLinkedSession(null)
        return
      }
      current = { sessionID: session.sessionID, transport, stop: deps.follow(transport) }
      void save(source, session).catch(() => {})
      deps.setLinkedSession(session.sessionID)
      for (const thread of deps.threads()) {
        if (thread.state === "queued" || thread.state === "working") transport.follow(thread.id)
      }
    },
    close() {
      generation++
      drop()
      deps.setLinkedSession(null)
    },
  }
}
