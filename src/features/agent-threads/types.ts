/**
 * Agent threads (spec 121): line-anchored conversations with riff's agent
 * and the PR's opencode session, which never go to GitHub.
 */

import type { AnchorPlacement } from "../../types"

/** Where the thread's subagent is, as the session reports it; `idle` while no subagent has it. */
export type AgentThreadState = "idle" | "queued" | "working" | "done" | "failed"

export type AgentAuthor = "you" | "riff" | "opencode"

export interface AgentMessage {
  author: AgentAuthor
  /** ISO time the message was written. */
  at: string
  /** As typed: an `@line` or `@pr` stays a token here, and its expansion is in `attachments`. */
  body: string
  /**
   * What the reviewer's `@` tokens named when the message was sent (the
   * chat's attachments, spec 102), read from the cursor then. Kept with the
   * message, so a later answer or an opencode invite reads the same lines
   * wherever the cursor has gone since.
   */
  attachments?: string[]
}

/** Anchored as a comment is: the last line of the range, and its first where it spans several. */
export interface AgentThreadAnchor {
  filename: string
  line: number
  startLine?: number
  side: "LEFT" | "RIGHT"
  /** The anchored line as it read when the thread started, which says it moved (spec 083). */
  anchorHash?: string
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
