import { withoutCommand } from "../agent-threads/route"
import { reactionState, type AgentMessage, type AgentThread } from "../agent-threads/types"

/**
 * The words a thread handing the reviewer's edits to opencode starts with
 * (spec 122, Handed to opencode), which the riff-threads skill and the agent
 * panel know it by.
 */
export const HANDOFF_HINT = "make this work (my edits are a hint)"

export function isEditHandoff(messages: readonly AgentMessage[]): boolean {
  const first = messages[0]
  return first !== undefined && first.author === "you" && withoutCommand(first.body).startsWith(HANDOFF_HINT)
}

/** opencode answered the hand-off without ✅ or ❌: a question, and the thread waits on the reviewer. */
export function handoffAsks(thread: Pick<AgentThread, "messages" | "state">): boolean {
  if (!isEditHandoff(thread.messages) || thread.state === "failed") return false
  const reacted = reactionState(thread.messages)
  return reacted !== "done" && reacted !== "failed" && thread.messages.at(-1)?.author === "opencode"
}
