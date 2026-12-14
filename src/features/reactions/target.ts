import type { AppState } from "../../state"
import type { ReactionTarget } from "../../types"
import { highlightedComment } from "../inline-comment-overlay/view-actions"
import { conversationReactionTarget } from "../inline-comment-overlay/conversation"

/**
 * What React… and Copy Comment Link act on: whatever has focus when they
 * are asked, picked the way `filterTarget` picks what Ctrl-f narrows.
 *
 * Derived rather than stored: a stored copy goes stale whenever the
 * highlight moves by a path that forgets to rewrite it, and then React…
 * lands on a comment the reader is no longer looking at.
 *
 * `overviewTarget` is a thunk so the PR overview is asked only when it is
 * the view on screen; `agentTarget`, the agent panel's highlighted
 * message, only when that panel has focus.
 */
export function reactionTargetOf(
  state: AppState,
  overviewTarget: () => ReactionTarget | null,
  agentTarget: () => ReactionTarget | null = () => null,
): ReactionTarget | null {
  if (state.focusedPanel === "agent-threads") return agentTarget()
  const panelOpen = state.inlineCommentOverlay.open
  if (panelOpen && state.focusedPanel === "comments") return highlightedTarget(state)
  if (state.viewMode === "state") return overviewTarget()
  if (state.viewMode === "diff" && panelOpen) return highlightedTarget(state)
  return null
}

function highlightedTarget(state: AppState): ReactionTarget | null {
  const highlighted = highlightedComment(state)
  if (highlighted?.conversation) return conversationReactionTarget(state.prInfo, highlighted.conversation)
  const githubId = highlighted?.githubId
  return githubId ? { kind: "review-comment", githubId } : null
}
