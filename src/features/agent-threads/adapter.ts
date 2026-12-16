import type { Comment } from "../../types"
import { panelItems, panelStops } from "../../utils/threads"
import type { AgentMessage, AgentThread, AgentThreadState } from "./types"
import { AGENT_REACTIONS, STOPPED } from "./types"
import { handoffAsks } from "../edits/handoff-line"

/**
 * What the panel says on an agent's row: the opencode session's state, or
 * riff's agent thinking before its first word and answering after it. The
 * summary is what opencode touched, once done.
 */
export interface AgentThreadStatus {
  /** `asking`: opencode answered edits handed to it (spec 122) with a question, and waits on the reviewer. */
  state: AgentThreadState | "thinking" | "answering" | "asking"| "thinking" | "answering"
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
  /** The threads flipped away from their default fold (state.ts). */
  toggledThreads?: ReadonlySet<string>
  /** H: resolved threads left out of the panel. */
  openOnly?: boolean
  /** `/`: the threads with a message whose author, text or file holds it, as the human panel's filter keeps a thread whole. */
  filter?: string
}

function filtered(threads: readonly AgentThread[], filter: string | undefined): readonly AgentThread[] {
  const needle = filter?.toLowerCase() ?? ""
  if (!needle) return threads
  return threads.filter((thread) =>
    (thread.anchor?.filename.toLowerCase().includes(needle) ?? false) ||
    thread.messages.some((message) => message.author.toLowerCase().includes(needle) || message.body.toLowerCase().includes(needle))
  )
}

/** The threads the panel draws: those `/` keeps, and under H the open ones alone. */
export function agentPanelThreads(threads: readonly AgentThread[], view: AgentPanelView = {}): readonly AgentThread[] {
  const kept = filtered(threads, view.filter)
  return view.openOnly ? kept.filter((thread) => !thread.resolved) : kept
}

/** How many threads H keeps out of the panel, counted after `/` as the human panel's header counts them. */
export function agentHiddenThreadCount(threads: readonly AgentThread[], view: AgentPanelView = {}): number {
  return view.openOnly ? filtered(threads, view.filter).filter((thread) => thread.resolved).length : 0
}

/** The id of the row riff's answer streams into, until the stored message takes its place. */
export const streamingId = (threadId: string) => `${threadId}#streaming`

/** The id of the row opencode's answer is awaited in, until the stored message takes its place. */
export const opencodePendingId = (threadId: string) => `${threadId}#opencode`

/** Whether a comment is a row an agent is still answering in, which is no message of the thread's. */
export function isPendingRow(id: string): boolean {
  return id.endsWith("#streaming") || id.endsWith("#opencode")
}

/**
 * Agent threads as the comments the thread panel's model and the diff's
 * signs read. They exist only at those two inputs: never in
 * `state.comments`, so sync, the pickers and the counts never see one, and
 * `kind: "agent"` keeps publishing refusing them should one get there.
 * While an agent answers, the thread ends in a row for it (`withPending`,
 * which the diff's signs leave out): riff's with what it has streamed so
 * far, opencode's empty, its state said by `agentThreadStatuses`.
 */
export function agentThreadsAsComments(
  threads: readonly AgentThread[],
  streaming: ReadonlyMap<string, string> = new Map(),
  withPending = true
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
      ...(!reply && thread.placement ? { agentPlacement: thread.placement } : {}),
      author: message.author,
      ...(reply ? { inReplyTo: thread.id } : {}),
      ...(thread.resolved ? { isThreadResolved: true } : {}),
      // The reviewer's alone: each is one, and theirs.
      ...(message.reactions?.length ? { reactions: message.reactions.map((content) => ({ content, count: 1, viewerHasReacted: true })) } : {}),
      ...(message.agentReactions?.length ? { agentReactions: message.agentReactions.map((reaction) => AGENT_REACTIONS[reaction]) } : {}),
    })
    const stored = thread.messages.map((message, i) => comment(agentMessageId(thread.id, i), message, i > 0))
    if (stored.length === 0 || !withPending) return stored
    // After every stored message, so they sort last in the thread whatever the clocks say. Replies sort by
    // their time as text, so whole seconds later: `…:00.002Z` sorts before a stored `…:00Z`.
    const last = Math.max(...thread.messages.map((m) => Date.parse(m.at)))
    const after = (seconds: number) => new Date(last + seconds * 1000).toISOString()
    const answering = streaming.get(thread.id)
    return [
      ...stored,
      ...(answering !== undefined ? [comment(streamingId(thread.id), { author: "riff", at: after(1), body: answering.trim() }, true)] : []),
      // Why it failed, or how far a session riff starts for it got, is the row's text, which wraps as a message does.
      ...(opencodePending(thread) && !pendingOnLastMessage(thread)
        ? [comment(opencodePendingId(thread.id), { author: "opencode", at: after(2), body: (thread.state === "failed" && !stopped(thread)) || thread.state === "queued" ? (thread.summary ?? "") : "" }, true)]
        : []),
    ]
  })
}

/** The reader stopped it (`S`), which is no failure to explain. */
const stopped = (thread: AgentThread) => thread.state === "failed" && thread.summary === STOPPED

/** Whether the thread ends in a row for opencode: while it has the thread, and after it failed until the next message. */
function opencodePending(thread: AgentThread): boolean {
  return thread.state === "queued" || thread.state === "working" || thread.state === "failed"
}

/**
 * Whether opencode's state goes on its own last message rather than a row
 * of its own: a second opencode row with nothing to say under one that just
 * spoke (the lead saying why it waits, say) reads as two answers. A row that
 * has text, why it failed or how far a start got, keeps its row.
 */
function pendingOnLastMessage(thread: AgentThread): boolean {
  const quiet = thread.state === "working" || (thread.state === "queued" && !thread.summary)
  return quiet && thread.messages.at(-1)?.author === "opencode"
}

/**
 * What each pending row says, by its id: riff thinking until its first
 * word and answering after, opencode queued, working or failed (the
 * reason is the row's text), on opencode's own last message when that is
 * what the thread ends in. The other stored messages carry none, but the last
 * of opencode's says it is done, and what it touched, once it is.
 */
export function agentThreadStatuses(
  threads: readonly AgentThread[],
  streaming: ReadonlyMap<string, string> = new Map()
): ReadonlyMap<string, AgentThreadStatus> {
  return new Map(
    threads.flatMap((thread): [string, AgentThreadStatus][] => {
      if (thread.messages.length === 0) return []
      const answering = streaming.get(thread.id)
      const riff: [string, AgentThreadStatus][] =
        answering !== undefined ? [[streamingId(thread.id), { state: answering.trim() ? "answering" : "thinking", summary: null }]] : []
      if (opencodePending(thread)) {
        const row = pendingOnLastMessage(thread) ? agentMessageId(thread.id, thread.messages.length - 1) : opencodePendingId(thread.id)
        // Stopped says so in its chip, `✗ stopped`, and has no reason under it.
        return [...riff, [row, { state: thread.state, summary: stopped(thread) ? STOPPED : null }]]
      }
      if (handoffAsks(thread)) return [...riff, [agentMessageId(thread.id, thread.messages.length - 1), { state: "asking", summary: null }]]
      const answered = thread.messages.findLastIndex((m) => m.author === "opencode")
      if (thread.state === "done" && answered >= 0) return [...riff, [agentMessageId(thread.id, answered), { state: "done", summary: thread.summary }]]
      return riff
    })
  )
}

function stopsOf(threads: readonly AgentThread[], view: AgentPanelView): Comment[] {
  const folds = { toggledThreadIds: view.toggledThreads ?? new Set<string>(), openShelves: view.openShelves ?? new Set<string>() }
  return panelStops(panelItems(agentThreadsAsComments(agentPanelThreads(threads, view), view.streaming), folds))
}

/** The rows j and k walk, in order, as the panel draws them. */
export function agentPanelStops(threads: readonly AgentThread[], view: AgentPanelView = {}): Comment[] {
  return stopsOf(threads, view)
}

/** How many rows j and k walk: the panel's stops, each thread folded as `view` says. */
export function agentThreadStops(threads: readonly AgentThread[], view: AgentPanelView = {}): number {
  return stopsOf(threads, view).length
}

/**
 * The comments the diff signs: the review's, and the agent threads' after them, which a line's review comment outranks.
 * A lost thread has no line to sign.
 */
export function withAgentThreads(comments: Comment[], threads: readonly AgentThread[]): Comment[] {
  const signed = threads.filter((thread) => thread.placement?.kind !== "lost")
  return signed.length === 0 ? comments : [...comments, ...agentThreadsAsComments(signed, new Map(), false)]
}

/** The stop a thread's root sits at, for j and k; null for a thread folded away on a closed shelf. */
export function agentThreadStopOf(threads: readonly AgentThread[], id: string, view: AgentPanelView = {}): number | null {
  const at = stopsOf(threads, view).findIndex((stop) => !stop.shelf && stop.id === id)
  return at < 0 ? null : at
}

/** The row under the panel's highlight: a message, a pending row or a shelf's row. */
export function agentStopAt(threads: readonly AgentThread[], index: number, view: AgentPanelView = {}): Comment | null {
  return stopsOf(threads, view)[index] ?? null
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

/** The stop the next (1) or the previous (-1) thread or shelf starts at, from `index`; null past either end. */
export function agentAdjacentThreadStop(threads: readonly AgentThread[], index: number, delta: 1 | -1, view: AgentPanelView = {}): number | null {
  const stops = stopsOf(threads, view)
  const groupOf = (stop: Comment) => (stop.shelf ? stop.id : (stop.inReplyTo ?? stop.id))
  const current = stops[index]
  if (!current) return null
  const here = groupOf(current)
  if (delta === 1) {
    const next = stops.findIndex((stop, i) => i > index && groupOf(stop) !== here)
    return next < 0 ? null : next
  }
  // Back to where the thread before this one starts: past this thread's own first row, then to the first of the one before.
  const start = stops.findIndex((stop) => groupOf(stop) === here)
  if (start <= 0) return null
  const before = groupOf(stops[start - 1]!)
  return stops.findIndex((stop) => groupOf(stop) === before)
}

/** The thread whose anchor holds a line, which a range holds from its first line to its last; the latest of several. */
export function agentThreadOnLine(threads: readonly AgentThread[], at: { filename: string; line: number; side: "LEFT" | "RIGHT" }): AgentThread | null {
  return (
    threads.findLast((thread) => {
      const anchor = thread.anchor
      if (!anchor || thread.placement?.kind === "lost" || anchor.filename !== at.filename || anchor.side !== at.side) return false
      return (anchor.startLine ?? anchor.line) <= at.line && at.line <= anchor.line
    }) ?? null
  )
}
