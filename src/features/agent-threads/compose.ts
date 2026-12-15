/**
 * Writing in an agent thread (spec 121): starting one, replying in one and
 * resolving one. A message is on disk before anyone is asked to answer it,
 * so an answer that fails, or a riff that quits mid-answer, never takes
 * the question with it, and `riff threads` already sees it.
 */

import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import type { BlockAnchor } from "../comments/block-anchor"
import { routeMessage } from "./route"
import type { AgentComposing, AgentThreadsState } from "./state"
import type { AgentMessage, AgentThread, AgentThreadAnchor } from "./types"
import type { ReactionContent } from "../../types"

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
