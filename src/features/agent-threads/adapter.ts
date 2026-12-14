import type { Comment } from "../../types"
import { panelItems, panelStops } from "../../utils/threads"
import type { AgentThread, AgentThreadState } from "./types"

/** What the panel says about a thread's subagent, keyed by the thread's root comment. */
export interface AgentThreadStatus {
  state: AgentThreadState
  summary: string | null
}

/** A reply's id: the thread's own and the message's place in it, stable while messages are only appended. */
export function agentMessageId(threadId: string, index: number): string {
  return index === 0 ? threadId : `${threadId}#${index}`
}

/**
 * Agent threads as the comments the thread panel's model and the diff's
 * signs read. They exist only at those two inputs: never in
 * `state.comments`, so sync, the pickers and the counts never see one, and
 * `kind: "agent"` keeps publishing refusing them should one get there.
 */
export function agentThreadsAsComments(threads: readonly AgentThread[]): Comment[] {
  return threads.flatMap((thread) => {
    // A thread on the PR is on no file: the empty name sorts it first, as the PR's conversation is in the human panel.
    const anchor = thread.anchor ?? { filename: "", line: 0, side: "RIGHT" as const }
    return thread.messages.map((message, i): Comment => ({
      id: agentMessageId(thread.id, i),
      filename: anchor.filename,
      line: anchor.line,
      ...(anchor.startLine !== undefined ? { startLine: anchor.startLine } : {}),
      side: anchor.side,
      body: message.body,
      createdAt: message.at,
      status: "local",
      kind: "agent",
      ...(anchor.anchorHash !== undefined ? { anchorHash: anchor.anchorHash } : {}),
      author: message.author,
      ...(i > 0 ? { inReplyTo: thread.id } : {}),
      ...(thread.resolved ? { isThreadResolved: true } : {}),
    }))
  })
}

/** Each thread's subagent state and summary, by root id; a thread nobody invited (`idle`) has none. */
export function agentThreadStatuses(threads: readonly AgentThread[]): ReadonlyMap<string, AgentThreadStatus> {
  return new Map(
    threads.filter((thread) => thread.state !== "idle").map((thread) => [thread.id, { state: thread.state, summary: thread.summary }])
  )
}

/** How many rows j and k walk: the panel's stops, with every thread at its default fold. */
export function agentThreadStops(threads: readonly AgentThread[]): number {
  return panelStops(panelItems(agentThreadsAsComments(threads), { toggledThreadIds: new Set(), openShelves: new Set() })).length
}

/** The comments the diff signs: the review's, and the agent threads' after them, which a line's review comment outranks. */
export function withAgentThreads(comments: Comment[], threads: readonly AgentThread[]): Comment[] {
  return threads.length === 0 ? comments : [...comments, ...agentThreadsAsComments(threads)]
}

/** The stop a thread's root sits at, for j and k; null for a thread folded away on a shelf. */
export function agentThreadStopOf(threads: readonly AgentThread[], id: string): number | null {
  const stops = panelStops(panelItems(agentThreadsAsComments(threads), { toggledThreadIds: new Set(), openShelves: new Set() }))
  const at = stops.findIndex((stop) => !stop.shelf && stop.id === id)
  return at < 0 ? null : at
}

/** The thread under the panel's highlight, by id; null on a shelf of resolved threads or past the end. */
export function agentThreadAtStop(threads: readonly AgentThread[], index: number): AgentThread | null {
  const stop = panelStops(panelItems(agentThreadsAsComments(threads), { toggledThreadIds: new Set(), openShelves: new Set() }))[index]
  if (!stop || stop.shelf) return null
  const id = stop.inReplyTo ?? stop.id
  return threads.find((thread) => thread.id === id) ?? null
}
