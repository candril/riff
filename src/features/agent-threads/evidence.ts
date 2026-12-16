/**
 * Whether a thread's stored state still has evidence behind it (spec 121).
 * `queued` and `working` are claims about a session riff may no longer hear
 * from: the event that would end them can be lost to a restart, a dropped
 * stream or a reply written by `riff threads reply`. opencode's reply in the
 * thread is evidence that outlasts all of those, so it ends any queued or
 * working stored before it. One stored after it stands: the lead answered,
 * then a subagent took the thread up again.
 */

import { invitesOpencode } from "./route"
import type { AgentThreadState } from "./types"

interface Said {
  author: string
  body: string
  at: string
}

/**
 * opencode's last reply after the reviewer last asked it (their last
 * `/opencode` message, or their last message where none says so); null when
 * it has not answered since.
 */
export function replySinceAsked<M extends Said>(messages: readonly M[]): M | null {
  const asked = messages.findLastIndex((m) => m.author === "you" && invitesOpencode(m.body))
  const from = asked >= 0 ? asked : messages.findLastIndex((m) => m.author === "you")
  const replied = messages.findLastIndex((m) => m.author === "opencode")
  return replied > from ? messages[replied]! : null
}

/** Whether opencode has answered the reviewer's last ask in the thread. */
export function opencodeAnswered(messages: readonly Said[]): boolean {
  return replySinceAsked(messages) !== null
}

export interface StateEvidence {
  state: AgentThreadState
  /** When the state was written; absent in threads stored before riff kept it, which count as older than any reply. */
  stateAt?: string
  messages: readonly Said[]
}

/** A queued or working stored before opencode's reply to the last ask: over, whatever the session said or failed to. */
export function outlivedByReply(thread: StateEvidence): boolean {
  if (thread.state !== "queued" && thread.state !== "working") return false
  const reply = replySinceAsked(thread.messages)
  if (!reply) return false
  const stateAt = thread.stateAt ? Date.parse(thread.stateAt) : NaN
  return Number.isNaN(stateAt) || stateAt < Date.parse(reply.at)
}
