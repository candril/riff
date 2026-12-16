/**
 * Agent threads (spec 121): line-anchored conversations with riff's agent
 * and the PR's opencode session, which never go to GitHub.
 */

import type { AnchorPlacement, ReactionContent } from "../../types"
import type { AnchorContext } from "../../utils/anchor-context"

/** Where the thread's subagent is, as the session reports it; `idle` while no subagent has it. */
export type AgentThreadState = "idle" | "queued" | "working" | "done" | "failed"

/** The summary of a `failed` thread the reader stopped, which the panel shows in place of "failed". */
export const STOPPED = "stopped"

export type AgentAuthor = "you" | "riff" | "opencode"

export interface AgentMessage {
  author: AgentAuthor
  /** ISO time the message was written. */
  at: string
  /** As typed, a leading `/opencode` included. */
  body: string
  /** The message's file in the thread's folder, which reactions are kept by; set once it is stored. */
  file?: string
  /** The reviewer's reactions, in the order of REACTION_CONTENT; left out while there are none. */
  reactions?: ReactionContent[]
  /** opencode's (`riff threads react`), in the order of AGENT_REACTIONS; left out while there are none. */
  agentReactions?: AgentReaction[]
}

/**
 * What opencode reacts with in place of a message: it took the thread up,
 * it is done, it failed. Not GitHub's reactions: these never leave riff.
 */
export const AGENT_REACTIONS = { eyes: "👀", done: "✅", failed: "❌" } as const
export type AgentReaction = keyof typeof AGENT_REACTIONS
export const AGENT_REACTION_NAMES = Object.keys(AGENT_REACTIONS) as AgentReaction[]

/** `eyes`, `done`, `failed`, their emoji, or the usual other names for them; null for anything else. */
export function parseAgentReaction(word: string): AgentReaction | null {
  const aliases: Record<string, AgentReaction> = {
    eyes: "eyes", "👀": "eyes",
    done: "done", "✅": "done", check: "done", white_check_mark: "done",
    failed: "failed", "❌": "failed", x: "failed", fail: "failed",
  }
  return aliases[word.trim().replace(/^:|:$/g, "").toLowerCase()] ?? null
}

/**
 * The state opencode's reactions on the thread's last message of yours say:
 * ❌ failed, ✅ done, 👀 working; null without any.
 */
export function reactionState(messages: readonly AgentMessage[]): "working" | "done" | "failed" | null {
  const asked = messages.findLast((message) => message.author === "you")
  const reacted = asked?.agentReactions ?? []
  if (reacted.includes("failed")) return "failed"
  if (reacted.includes("done")) return "done"
  if (reacted.includes("eyes")) return "working"
  return null
}

/** Anchored as a comment is: the last line of the range, and its first where it spans several. */
export interface AgentThreadAnchor {
  filename: string
  line: number
  startLine?: number
  side: "LEFT" | "RIGHT"
  /** The anchored line as it read when the thread started, which says it moved (spec 083). */
  anchorHash?: string
  /** The lines around it as they read then, which find what replaced it once it changes. */
  anchorContext?: AnchorContext
}

export interface AgentThread {
  id: string
  /** Null for a thread about the PR as a whole, which the panel lists first, as the PR's conversation tops the human panel (spec 119). */
  anchor: AgentThreadAnchor | null
  resolved: boolean
  state: AgentThreadState
  /** What the subagent touched, in one line ("edited 3 files"); null until it says. */
  summary: string | null
  messages: AgentMessage[]
  /**
   * Set where the anchor's line is no longer where it was stored, read
   * from the PR's files as riff has them; never stored. A moved thread's
   * `anchor` is already placed at the new line.
   */
  placement?: AnchorPlacement
}
