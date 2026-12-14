/**
 * Reacting to a message in an agent thread (spec 121) with the human
 * panel's `+` and its picker. The reactions are the reviewer's alone and
 * stay with the thread (storage/agent-threads.ts); what one on opencode's
 * message sends is compose.ts's toggleAgentReaction.
 */

import type { ReactionContent, ReactionTarget } from "../../types"
import { agentMessageId, agentStopAt, isPendingRow } from "./adapter"
import { toggleAgentReaction, type AgentComposeDeps } from "./compose"
import type { AgentThreadsState } from "./state"

/** The message under the agent panel's highlight as what React… acts on; null on a pending row, a shelf or past the end. */
export function agentReactionTarget(agentThreads: Pick<AgentThreadsState, "threads" | "highlightedIndex" | "view">): ReactionTarget | null {
  const threads = agentThreads.threads()
  const stop = agentStopAt(threads, agentThreads.highlightedIndex(), agentThreads.view())
  if (!stop || stop.shelf || isPendingRow(stop.id)) return null
  const threadId = stop.inReplyTo ?? stop.id
  const thread = threads.find((t) => t.id === threadId)
  const index = thread?.messages.findIndex((_, i) => agentMessageId(threadId, i) === stop.id) ?? -1
  const message = thread?.messages[index]
  if (!message) return null
  return {
    kind: "agent-message",
    threadId,
    index,
    author: message.author,
    reactions: stop.reactions ?? [],
  }
}

/** The picker's pick on an agent message: toggled on the thread as it is loaded now. */
export async function toggleAgentReactionOn(
  deps: AgentComposeDeps & { agentThreads: Pick<AgentThreadsState, "threads" | "upsert" | "linkedSession"> },
  target: Extract<ReactionTarget, { kind: "agent-message" }>,
  content: ReactionContent
): Promise<void> {
  const thread = deps.agentThreads.threads().find((t) => t.id === target.threadId)
  if (thread) await toggleAgentReaction(deps, thread, target.index, content)
}
