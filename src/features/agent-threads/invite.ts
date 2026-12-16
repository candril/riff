/**
 * Handing an agent thread to the PR's opencode session (spec 121). The lead
 * session gets a terse prompt: one header line naming the thread, the PR
 * and the anchor, then what was said that it has not seen, the reviewer's
 * `/opencode` taken out. What to do with it is the riff-threads skill's
 * (src/cli/opencode-skill.ts); the prompt carries only how terse to answer.
 */

import type { OpencodeTransport } from "../../providers/opencode/transport"
import { appendMessage, patchThread, type StoredAgentThread } from "../../storage/agent-threads"
import type { ThreadStore } from "./riff-answer"
import { withoutCommand } from "./route"
import type { AgentMessage, AgentThreadAnchor } from "./types"
import { REACTION_META, type ReactionContent } from "../../types"
import { describeKey, reviewKeyOf } from "../../storage/review-key"

const fileStore: ThreadStore = { appendMessage, patchThread }

/** `path:line`, `path:start-end`, or `whole PR`; a removed line's side is said, since its number is the base's. */
export function invitePlace(anchor: AgentThreadAnchor | null): string {
  if (!anchor) return "whole PR"
  const lines = anchor.startLine && anchor.startLine !== anchor.line ? `${anchor.startLine}-${anchor.line}` : String(anchor.line)
  return `${anchor.filename}:${lines}${anchor.side === "LEFT" ? " (old)" : ""}`
}

const said = (message: AgentMessage) => `${message.author}: ${message.author === "you" ? withoutCommand(message.body) : message.body}`

/**
 * The messages the session has not seen: everything after opencode's last
 * message in the thread, which is already in its history, or the whole
 * thread before it has answered.
 */
export function unseenByOpencode(messages: readonly AgentMessage[]): readonly AgentMessage[] {
  return messages.slice(messages.findLastIndex((m) => m.author === "opencode") + 1)
}

/** `owner/repo#7` for a PR, `owner/repo@bookmark` for local changes riff keyed by their bookmark. */
export function reviewLabel(source: string): string {
  if (source.startsWith("gh:")) return source.slice("gh:".length)
  const key = reviewKeyOf(source)
  return key ? describeKey(key) : source
}

const header = (thread: StoredAgentThread, source: string) => `riff thread ${thread.id} · ${reviewLabel(source)} · ${invitePlace(thread.anchor)}`

/**
 * How to answer, under the header of every prompt: the skill says it too,
 * but a subagent handed the prompt may never have read the skill, and a
 * wall of text in a narrow panel is what this keeps out.
 */
export function terseRules(thread: StoredAgentThread): string[] {
  const id = thread.id.slice(0, 8)
  return [
    `Taking it up: \`riff threads react ${id} 👀\`. Done: \`riff threads react ${id} ✅\` (❌ failed) and one line at most, e.g. "done in wpupvypy".`,
    "More only to ask a question or answer one, with `riff threads reply`. No summaries.",
  ]
}

/**
 * What the lead session is sent for `thread`, whose last message is the
 * reviewer's request. `source` is the PR as riff keys it. `prUrl` goes
 * under the header in the first prompt of a session riff started: cardo
 * links a session to the PR its conversation names by url.
 */
export function opencodePrompt(thread: StoredAgentThread, source: string, prUrl?: string): string {
  const messages = unseenByOpencode(thread.messages)
  return [header(thread, source), ...(prUrl ? [prUrl] : []), ...terseRules(thread), "", ...messages.map(said)].join("\n")
}

const QUOTED_LENGTH = 80

/** The message's first line, cut short, which names it to a session that has it in its history. */
function quoted(body: string): string {
  const first = body.trim().split("\n")[0]!.trim()
  return JSON.stringify(first.length > QUOTED_LENGTH ? `${first.slice(0, QUOTED_LENGTH - 1)}…` : first)
}

/** What a thumb means; every other reaction is opencode's to read. */
const REACTION_MEANING: Partial<Record<ReactionContent, string>> = {
  "+1": "yes: do what you asked or suggested",
  "-1": "no: drop it",
}

/**
 * What the lead session is sent when the reviewer reacts to opencode's
 * message at `index`: the thread's header line, then one line naming the
 * message and saying what the reaction means.
 */
export function reactionPrompt(thread: StoredAgentThread, source: string, index: number, content: ReactionContent): string {
  const message = thread.messages[index]
  const { emoji } = REACTION_META[content]
  const meaning = REACTION_MEANING[content]
  const reacted = `you reacted ${emoji}${meaning ? ` (${meaning})` : ""} to ${message?.author ?? "opencode"}: ${quoted(message?.body ?? "")}`
  return [header(thread, source), ...terseRules(thread), "", reacted].join("\n")
}

export interface OpencodeInviterDeps {
  /** The transport to the PR's session, or null while none is linked. */
  transport: () => OpencodeTransport | null
  source: string
  store?: ThreadStore
  /** The thread's files changed, so its reader loads them again. */
  saved?: (threadId: string) => void
}

export type OpencodeInviter = ReturnType<typeof createOpencodeInviter>

export function createOpencodeInviter(deps: OpencodeInviterDeps) {
  const store = deps.store ?? fileStore

  async function write(threadId: string, run: () => Promise<unknown>) {
    await run().catch(() => {})
    deps.saved?.(threadId)
  }

  /**
   * Sends `prompt` for the thread to the lead session and marks it queued
   * before the send, so a `working` that races the answer is not
   * overwritten. False when there is no session to send to.
   */
  async function hand(thread: StoredAgentThread, prompt: string): Promise<boolean> {
    const transport = deps.transport()
    if (!transport) return false
    await write(thread.id, () => store.patchThread(deps.source, thread.id, { state: "queued", summary: null }))
    try {
      await transport.send(thread.id, prompt)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      // The panel says why on opencode's row, until the next message.
      await write(thread.id, () => store.patchThread(deps.source, thread.id, { state: "failed", summary: `could not hand it over: ${reason}` }))
    }
    return true
  }

  return {
    /** The thread's unseen messages to the session; false without one, and the caller answers otherwise. */
    invite: (thread: StoredAgentThread, prUrl?: string): Promise<boolean> => hand(thread, opencodePrompt(thread, deps.source, prUrl)),
    /** The reviewer's reaction to the message at `index`, to the same session, the same way. */
    react: (thread: StoredAgentThread, index: number, content: ReactionContent): Promise<boolean> =>
      hand(thread, reactionPrompt(thread, deps.source, index, content)),
  }
}
