import type { Comment } from "../../types"
import { panelItems, panelStops } from "../../utils/threads"
import type { AgentMessage, AgentThread, AgentThreadState } from "./types"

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
 * What the agent panel shows beyond the threads themselves: riff's answers
 * still streaming in, by thread id, and the files whose shelf of resolved
 * threads is open. Every function that counts the panel's stops takes it,
 * so j and k walk the rows the panel draws.
 */
export interface AgentPanelView {
  streaming?: ReadonlyMap<string, string>
  openShelves?: ReadonlySet<string>
}

/** The id of the reply an answer streams into, until the stored message takes its place. */
export const streamingId = (threadId: string) => `${threadId}#streaming`

/** Shown while riff's agent has not said its first word. */
export const STREAMING_PLACEHOLDER = "…"

/**
 * Agent threads as the comments the thread panel's model and the diff's
 * signs read. They exist only at those two inputs: never in
 * `state.comments`, so sync, the pickers and the counts never see one, and
 * `kind: "agent"` keeps publishing refusing them should one get there.
 * An answer still streaming is the thread's last reply.
 */
export function agentThreadsAsComments(
  threads: readonly AgentThread[],
  streaming: ReadonlyMap<string, string> = new Map()
): Comment[] {
  return threads.flatMap((thread) => {
    // A thread on the PR is on no file: the empty name sorts it first, as the PR's conversation is in the human panel.
    const anchor = thread.anchor ?? { filename: "", line: 0, side: "RIGHT" as const }
    const comment = (id: string, message: AgentMessage, reply: boolean): Comment => ({
      id,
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
      ...(reply ? { inReplyTo: thread.id } : {}),
      ...(thread.resolved ? { isThreadResolved: true } : {}),
    })
    const stored = thread.messages.map((message, i) => comment(agentMessageId(thread.id, i), message, i > 0))
    const pending = streaming.get(thread.id)
    if (pending === undefined || stored.length === 0) return stored
    // After every stored message, so it sorts last in the thread whatever the clocks say.
    const last = Math.max(...thread.messages.map((m) => Date.parse(m.at)))
    const answer: AgentMessage = { author: "riff", at: new Date(last + 1).toISOString(), body: pending.trim() || STREAMING_PLACEHOLDER }
    return [...stored, comment(streamingId(thread.id), answer, true)]
  })
}

/** Each thread's subagent state and summary, by root id; a thread nobody invited (`idle`) has none. */
export function agentThreadStatuses(threads: readonly AgentThread[]): ReadonlyMap<string, AgentThreadStatus> {
  return new Map(
    threads.filter((thread) => thread.state !== "idle").map((thread) => [thread.id, { state: thread.state, summary: thread.summary }])
  )
}

function stopsOf(threads: readonly AgentThread[], view: AgentPanelView): Comment[] {
  const folds = { toggledThreadIds: new Set<string>(), openShelves: view.openShelves ?? new Set<string>() }
  return panelStops(panelItems(agentThreadsAsComments(threads, view.streaming), folds))
}

/** How many rows j and k walk: the panel's stops, every thread at its default fold. */
export function agentThreadStops(threads: readonly AgentThread[], view: AgentPanelView = {}): number {
  return stopsOf(threads, view).length
}

/** The comments the diff signs: the review's, and the agent threads' after them, which a line's review comment outranks. */
export function withAgentThreads(comments: Comment[], threads: readonly AgentThread[]): Comment[] {
  return threads.length === 0 ? comments : [...comments, ...agentThreadsAsComments(threads)]
}

/** The stop a thread's root sits at, for j and k; null for a thread folded away on a closed shelf. */
export function agentThreadStopOf(threads: readonly AgentThread[], id: string, view: AgentPanelView = {}): number | null {
  const at = stopsOf(threads, view).findIndex((stop) => !stop.shelf && stop.id === id)
  return at < 0 ? null : at
}

/** The thread under the panel's highlight; null on a shelf's row or past the end. */
export function agentThreadAtStop(threads: readonly AgentThread[], index: number, view: AgentPanelView = {}): AgentThread | null {
  const stop = stopsOf(threads, view)[index]
  if (!stop || stop.shelf) return null
  const id = stop.inReplyTo ?? stop.id
  return threads.find((thread) => thread.id === id) ?? null
}

/** The file whose shelf of resolved threads the highlight is on, or null on any other row. */
export function agentShelfAtStop(threads: readonly AgentThread[], index: number, view: AgentPanelView = {}): string | null {
  const stop = stopsOf(threads, view)[index]
  return stop?.shelf ? stop.filename : null
}
