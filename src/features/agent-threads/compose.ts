/**
 * Writing in an agent thread (spec 121): starting one, replying in one and
 * resolving one. A message is on disk before anyone is asked to answer it,
 * so an answer that fails, or a riff that quits mid-answer, never takes
 * the question with it, and `riff threads` already sees it.
 */

import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import type { BlockAnchor } from "../comments/block-anchor"
import { invitesOpencode, routeMessage } from "./route"
import type { AgentComposing, AgentThreadsState } from "./state"
import type { AgentMessage, AgentThread, AgentThreadAnchor } from "./types"
import type { ReactionContent } from "../../types"
import { STOPPED } from "./types"
import { anchorContextOf } from "../../utils/anchor-context"
import { hashLine } from "../../utils/line-hash"

/**
 * Who a sent message goes to, handed the thread as stored with the message
 * in it. riff's agent (spec 121, S6) and the opencode invite (S9) sit
 * behind it.
 */
export interface AgentThreadDispatch {
  toRiff(thread: StoredAgentThread): void | Promise<void>
  toOpencode(thread: StoredAgentThread): void | Promise<void>
  /**
   * `/opencode` with no session chosen for the review key: riff asks which
   * one (or a new one), keeps the choice and hands it the thread; on Esc,
   * riff's agent answers. Without it the message goes to riff's agent as
   * typed.
   */
  chooseOpencode?(thread: StoredAgentThread): void | Promise<void>
  /** The reviewer reacted with `content` to opencode's message at `index`; only while a session is linked. */
  reactToOpencode?(thread: StoredAgentThread, index: number, content: ReactionContent): void | Promise<void>
  /**
   * Stops the linked session's work on the thread, which then ends failed
   * as stopped. False with no session linked: nothing there to stop.
   */
  stopOpencode?(thread: AgentThread): Promise<boolean>
}

export const noDispatch: AgentThreadDispatch = { toRiff() {}, toOpencode() {} }

export type AgentThreadWriter = Pick<
  ReturnType<typeof threadFiles>,
  "createThread" | "appendMessage" | "loadAgentThread" | "patchThread" | "toggleReaction"
>

const fileWriter: AgentThreadWriter = threadFiles()

export interface AgentComposeDeps {
  source: string
  agentThreads: Pick<AgentThreadsState, "upsert" | "linkedSession">
  dispatch: AgentThreadDispatch
  writer?: AgentThreadWriter
  now?: () => Date
}

/** Where a thread started from the diff is anchored: as the comment composer anchors a comment, the last line of a range carrying its first. */
export function agentAnchorOf(block: BlockAnchor): AgentThreadAnchor {
  const { filename, line, side } = block.anchor
  return {
    filename,
    line,
    side,
    ...(block.blockStart !== undefined ? { startLine: block.blockStart } : {}),
    ...(block.anchorHash !== undefined ? { anchorHash: block.anchorHash } : {}),
  }
}

/**
 * The anchor with the lines around it from `lines`, the file on its side,
 * which let it follow a change to its own lines (drift.ts). As it was where
 * `lines` does not read the anchored line as its hash says: they are not
 * the file the anchor was taken from.
 */
export function withAnchorContext(anchor: AgentThreadAnchor, lines: readonly string[] | null | undefined): AgentThreadAnchor {
  if (!lines || !anchor.anchorHash || anchor.anchorContext) return anchor
  const text = lines[anchor.line - 1]
  if (text === undefined || hashLine(text) !== anchor.anchorHash) return anchor
  return { ...anchor, anchorContext: anchorContextOf(lines, anchor.startLine ?? anchor.line, anchor.line) }
}

/**
 * Stores `text` as the reviewer's message, then hands the thread to
 * whoever the message asks for. Null for an empty message or a reply to a
 * thread that is gone.
 */
export async function sendAgentMessage(
  deps: AgentComposeDeps,
  composing: AgentComposing,
  text: string
): Promise<StoredAgentThread | null> {
  const body = text.trim()
  if (!body) return null
  const writer = deps.writer ?? fileWriter
  const message: AgentMessage = { author: "you", at: (deps.now?.() ?? new Date()).toISOString(), body }
  const thread =
    composing.kind === "new"
      ? await writer.createThread(deps.source, { anchor: composing.anchor, message })
      : await reply(writer, deps.source, composing.threadId, message)
  if (!thread) return null
  const route = routeMessage(body, deps.agentThreads.linkedSession() !== null, deps.dispatch.chooseOpencode !== undefined)
  // A failure is said until the next message; an invite sets the state anew itself, a choice only once it hands over.
  const settled = thread.state === "failed" && route.to !== "opencode" ? await clearFailure(writer, deps.source, thread) : thread
  deps.agentThreads.upsert(settled)
  if (route.to === "opencode") await deps.dispatch.toOpencode(settled)
  else if (route.to === "choose-opencode") await deps.dispatch.chooseOpencode!(settled)
  else await deps.dispatch.toRiff(settled)
  return settled
}

async function clearFailure(writer: AgentThreadWriter, source: string, thread: StoredAgentThread): Promise<StoredAgentThread> {
  await writer.patchThread(source, thread.id, { state: "idle", summary: null })
  return { ...thread, state: "idle", summary: null }
}

async function reply(writer: AgentThreadWriter, source: string, threadId: string, message: AgentMessage) {
  if (!(await writer.loadAgentThread(source, threadId))) return null
  await writer.appendMessage(source, threadId, message)
  return writer.loadAgentThread(source, threadId)
}

/** Resolved, or opened again, here alone: an agent thread is never on GitHub. */
export async function setAgentThreadResolved(
  deps: Pick<AgentComposeDeps, "source" | "agentThreads" | "writer">,
  thread: AgentThread,
  resolved: boolean
): Promise<void> {
  const writer = deps.writer ?? fileWriter
  await writer.patchThread(deps.source, thread.id, { resolved })
  deps.agentThreads.upsert({ ...thread, resolved })
}

/**
 * The reviewer's reaction on the thread's message at `index`, added or
 * taken off. Added to opencode's message while a session is linked, it is
 * sent to that session as a reply is (invite.ts says how); taken off, or on
 * riff's or the reviewer's own message, it is only shown.
 */
export async function toggleAgentReaction(
  deps: AgentComposeDeps,
  thread: AgentThread,
  index: number,
  content: ReactionContent
): Promise<void> {
  const message = thread.messages[index]
  if (!message) return
  if (!message.file) throw new Error("the message is not stored yet")
  const writer = deps.writer ?? fileWriter
  const reactions = await writer.toggleReaction(deps.source, thread.id, message.file, content)
  const { reactions: _, ...plain } = message
  const reacted = { ...plain, ...(reactions.length > 0 ? { reactions } : {}) }
  const updated = { ...thread, messages: thread.messages.map((m, i) => (i === index ? reacted : m)) }
  deps.agentThreads.upsert(updated)
  const added = reactions.includes(content)
  if (!added || message.author !== "opencode" || deps.agentThreads.linkedSession() === null) return
  const stored = await writer.loadAgentThread(deps.source, thread.id)
  if (stored) await deps.dispatch.reactToOpencode?.(stored, index, content)
}

/** Whether opencode has the thread now: queued in its lead's inbox or worked on. */
const running = (thread: Pick<AgentThread, "state">) => thread.state === "queued" || thread.state === "working"

/** The index of the reviewer's last message that asked opencode, or -1. */
export function lastOpencodePrompt(messages: readonly AgentMessage[]): number {
  return messages.findLastIndex((message) => message.author === "you" && invitesOpencode(message.body))
}

export type RetryOutcome = "sent" | "running" | "no-prompt" | "unlinked" | "gone"

/**
 * `R`: the thread's last `/opencode` prompt to the linked session again,
 * as if nothing after it had been said: what opencode answered to it is
 * left out of the prompt, which carries what it had not seen up to there.
 * Not while opencode still has the thread, which would run it twice.
 */
export async function retryAgentThread(deps: AgentComposeDeps, thread: AgentThread): Promise<RetryOutcome> {
  if (running(thread)) return "running"
  const writer = deps.writer ?? fileWriter
  const stored = await writer.loadAgentThread(deps.source, thread.id)
  if (!stored) return "gone"
  const asked = lastOpencodePrompt(stored.messages)
  if (asked < 0) return "no-prompt"
  if (deps.agentThreads.linkedSession() === null) return "unlinked"
  deps.agentThreads.upsert({ ...stored, state: "queued", summary: null })
  await deps.dispatch.toOpencode({ ...stored, messages: stored.messages.slice(0, asked + 1) })
  return "sent"
}

/**
 * `S`: what opencode does for the thread stopped, the thread then failed
 * as stopped. With no session linked there is nothing to interrupt, and
 * the thread is only marked, so a state left from a gone session ends.
 * False when opencode does not have the thread.
 */
export async function stopAgentThread(deps: AgentComposeDeps, thread: AgentThread): Promise<boolean> {
  if (!running(thread)) return false
  // The transport's failed event writes the reason it knows, "stopped" or not started yet.
  if (await deps.dispatch.stopOpencode?.(thread)) return true
  await (deps.writer ?? fileWriter).patchThread(deps.source, thread.id, { state: "failed", summary: STOPPED })
  deps.agentThreads.upsert({ ...thread, state: "failed", summary: STOPPED })
  return true
}
