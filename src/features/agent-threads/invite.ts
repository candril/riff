/**
 * Handing an agent thread to the PR's opencode session (spec 121). The lead
 * session gets a terse prompt: one header line naming the thread, the PR
 * and the anchor, what the reviewer's `@` tokens named, then what was said
 * that it has not seen. What to do with it is the riff-threads skill's
 * (src/cli/opencode-skill.ts), so the prompt carries no instructions.
 */

import type { OpencodeTransport } from "../../providers/opencode/transport"
import { appendMessage, patchThread, type StoredAgentThread } from "../../storage/agent-threads"
import type { ThreadStore } from "./riff-answer"
import type { AgentMessage, AgentThreadAnchor } from "./types"

const fileStore: ThreadStore = { appendMessage, patchThread }

/** `path:line`, `path:start-end`, or `whole PR`; a removed line's side is said, since its number is the base's. */
export function invitePlace(anchor: AgentThreadAnchor | null): string {
  if (!anchor) return "whole PR"
  const lines = anchor.startLine && anchor.startLine !== anchor.line ? `${anchor.startLine}-${anchor.line}` : String(anchor.line)
  return `${anchor.filename}:${lines}${anchor.side === "LEFT" ? " (old)" : ""}`
}

const OPENCODE_TOKEN = /(^|\s)@opencode\b[.,;:!?]?/g

const said = (message: AgentMessage) => {
  const body = message.author === "you" ? message.body.replace(OPENCODE_TOKEN, "$1").replace(/[ \t]{2,}/g, " ").trim() : message.body
  return `${message.author}: ${body}`
}

/**
 * The messages the session has not seen: everything after opencode's last
 * message in the thread, which is already in its history, or the whole
 * thread before it has answered.
 */
export function unseenByOpencode(messages: readonly AgentMessage[]): readonly AgentMessage[] {
  return messages.slice(messages.findLastIndex((m) => m.author === "opencode") + 1)
}

/** What the lead session is sent for `thread`, whose last message is the reviewer's request. `source` is the PR as riff keys it. */
export function opencodePrompt(thread: StoredAgentThread, source: string): string {
  const messages = unseenByOpencode(thread.messages)
  const attachments = messages.flatMap((m) => m.attachments ?? [])
  const lines = [`riff thread ${thread.id} · ${source.replace(/^gh:/, "")} · ${invitePlace(thread.anchor)}`]
  if (attachments.length > 0) lines.push("", attachments.join("\n\n"))
  lines.push("", ...messages.map(said))
  return lines.join("\n")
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

  return {
    /**
     * Sends the thread to the lead session and marks it queued before the
     * send, so a `working` that races the answer is not overwritten. False
     * when there is no session to send to: the caller answers otherwise.
     */
    async invite(thread: StoredAgentThread): Promise<boolean> {
      const transport = deps.transport()
      if (!transport) return false
      await write(thread.id, () => store.patchThread(deps.source, thread.id, { state: "queued", summary: null }))
      try {
        await transport.send(thread.id, opencodePrompt(thread, deps.source))
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        // The panel says why on opencode's row, until the next message.
        await write(thread.id, () => store.patchThread(deps.source, thread.id, { state: "failed", summary: `could not hand it over: ${reason}` }))
      }
      return true
    },
  }
}
