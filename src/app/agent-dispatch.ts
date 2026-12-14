/**
 * Who answers in the agent threads (spec 121), as app.ts wires it: riff's
 * agent for a message that invites no one, the PR's opencode session for
 * one that invites it while a session is linked. The answerer and the
 * transport belong to one PR, so a switch to another review starts over.
 */

import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { followOpencodeEvents } from "../features/agent-threads/events"
import { createOpencodeInviter } from "../features/agent-threads/invite"
import { createOpencodeLink, type OpencodeLinkDeps } from "../features/agent-threads/link"
import { createThreadAnswerer, type ThreadAnswerer } from "../features/agent-threads/riff-answer"
import type { AgentThreadsState } from "../features/agent-threads/state"
import type { Agent } from "../providers/agent/agent"
import type { DiffFile } from "../utils/diff-parser"

export interface AgentDispatchDeps {
  demo: boolean
  /** riff's agent for one thread: `reviewAgent(deps, DEMO_THREAD_REPLY)`. */
  agent: () => Agent
  agentThreads: Pick<AgentThreadsState, "setLinkedSession" | "threads" | "setStreaming">
  source: () => string
  /** The PR's url, or null for a review that is no PR. */
  prUrl: () => string | null
  files: () => readonly DiffFile[]
  /** A thread file riff wrote changed; the watcher skips riff's own writes. Settles once the threads are loaded again. */
  reload: () => void | Promise<void>
  /** riff's answer streamed on: the panel draws it as it comes. */
  render: () => void
  /** The session pushed. */
  afterPush: () => void
  /** The session lookup and connection, for tests and the smoke test. */
  link?: Pick<OpencodeLinkDeps, "lookup" | "connect" | "save">
}

export type AgentDispatch = ReturnType<typeof createAgentDispatch>

export function createAgentDispatch(deps: AgentDispatchDeps) {
  let answerer: { source: string; answerer: ThreadAnswerer } | null = null

  function answererFor(source: string): ThreadAnswerer {
    if (answerer?.source === source) return answerer.answerer
    answerer?.answerer.close()
    answerer = {
      source,
      answerer: createThreadAnswerer({
        agent: deps.agent(),
        source,
        files: deps.files,
        saved: deps.reload,
        streamed: (threadId, text) => {
          deps.agentThreads.setStreaming(threadId, text)
          deps.render()
        },
      }),
    }
    return answerer.answerer
  }

  const link = createOpencodeLink({
    ...deps.link,
    setLinkedSession: deps.agentThreads.setLinkedSession,
    threads: deps.agentThreads.threads,
    follow: (transport) =>
      followOpencodeEvents(transport, { source: deps.source(), saved: deps.reload, pushed: deps.afterPush }),
  })

  const toRiff = (thread: Parameters<AgentThreadDispatch["toRiff"]>[0]) => {
    // Not awaited: the answer streams in while the reviewer goes on.
    void answererFor(deps.source()).answer(thread)
  }

  const dispatch: AgentThreadDispatch = {
    toRiff,
    async toOpencode(thread) {
      const inviter = createOpencodeInviter({
        transport: link.transport,
        source: deps.source(),
        saved: deps.reload,
      })
      // The session went away between the route and the send: riff's agent answers rather than no one.
      if (!(await inviter.invite(thread))) toRiff(thread)
    },
    // A reaction is opencode's alone: with the session gone, it is only shown.
    async reactToOpencode(thread, index, content) {
      await createOpencodeInviter({ transport: link.transport, source: deps.source(), saved: deps.reload }).react(thread, index, content)
    },
  }

  return {
    dispatch,
    /** On load and refresh, never on a timer. `--demo` promises no network, so it never links. */
    relink(): Promise<void> {
      if (deps.demo) return Promise.resolve()
      return link.relink(deps.source(), deps.prUrl())
    },
    /** On quit, and before another review, whose threads have answerers and a session of their own. */
    close() {
      answerer?.answerer.close()
      answerer = null
      link.close()
    },
  }
}
