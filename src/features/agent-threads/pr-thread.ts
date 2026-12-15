/**
 * The agent thread about the PR as a whole (spec 121), which took the place
 * of spec 102's chat column. Ctrl-r, the chat's key, opens the agent panel
 * on it, and a PR's chat history becomes such a thread once.
 */

import { closeInlineCommentOverlay, type AppState } from "../../state"
import { appendMessage, createThread, loadAgentThreads, patchThread, type StoredAgentThread } from "../../storage/agent-threads"
import { takePrChat, type SavedChat } from "../../storage/chat"
import { hasReviewStore } from "../../storage/pr-store"
import { agentThreadStopOf } from "./adapter"
import type { AgentThreadsKeyDeps } from "./keys"
import { INTERRUPTED_MARK } from "./riff-answer"
import type { AgentMessage, AgentThread } from "./types"

/** The thread Ctrl-r opens: the first open one on no line, in the panel's order. */
export function prThreadOf(threads: readonly AgentThread[]): AgentThread | null {
  const candidates = threads.filter((thread) => thread.anchor === null && !thread.resolved)
  if (candidates.length === 0) return null
  const stop = (thread: AgentThread) => agentThreadStopOf(threads, thread.id) ?? Number.MAX_SAFE_INTEGER
  return candidates.reduce((first, thread) => (stop(thread) < stop(first) ? thread : first))
}

/**
 * Agent threads live in a review's own store: a PR's, or the local changes'
 * once they are keyed by their bookmark (or change id).
 */
export function hasAgentThreads(state: Pick<AppState, "appMode" | "source">): boolean {
  return state.appMode === "pr" || hasReviewStore(state.source)
}

/** Ctrl-r takes the agent panel's way only where there are agent threads. */
export function chatKeyOpensPrThread(state: AppState): boolean {
  return hasAgentThreads(state)
}

/** The chat's entries as thread messages, a second apart and ending when the chat was last written, so they sort as they were said. */
export function chatMessages(chat: SavedChat, endedAt: Date): AgentMessage[] {
  const said = chat.entries.flatMap((entry): Array<Omit<AgentMessage, "at">> => {
    if (entry.kind === "question") return [{ author: "you", body: entry.text }]
    const body = entry.interrupted ? [entry.text.trim(), INTERRUPTED_MARK].filter(Boolean).join("\n\n") : entry.text.trim()
    return entry.text.trim() ? [{ author: "riff", body }] : []
  })
  return said.map((message, i) => ({ ...message, at: new Date(endedAt.getTime() - (said.length - 1 - i) * 1000).toISOString() }))
}

export interface ChatAdoption {
  take: typeof takePrChat
  createThread: typeof createThread
  appendMessage: typeof appendMessage
  patchThread: typeof patchThread
}

const fileAdoption: ChatAdoption = { take: takePrChat, createThread, appendMessage, patchThread }

/**
 * Makes the PR's chat history a thread on the PR, once. The chat's session
 * becomes the thread's, so riff's agent goes on from where the chat was.
 * A history that cannot be moved is left in its renamed file rather than
 * failing the load.
 */
export async function adoptPrChat(source: string, adoption: ChatAdoption = fileAdoption): Promise<StoredAgentThread | null> {
  const taken = await adoption.take(source)
  if (!taken) return null
  const messages = chatMessages(taken.chat, taken.at)
  const [first, ...rest] = messages
  if (!first) return null
  try {
    const thread = await adoption.createThread(source, { anchor: null, message: first })
    for (const message of rest) await adoption.appendMessage(source, thread.id, message)
    if (taken.chat.sessionId) await adoption.patchThread(source, thread.id, { riffSessionId: taken.chat.sessionId })
    return { ...thread, messages }
  } catch {
    return null
  }
}

/** A PR's agent threads, its chat history among them from the first load on. */
export async function loadPrAgentThreads(source: string): Promise<StoredAgentThread[]> {
  await adoptPrChat(source)
  return loadAgentThreads(source)
}
