import type { CommentScope } from "../../diff-rows/comment-scope"
import { closeInlineCommentOverlay, type AppState } from "../../state"
import { exitVisualMode, isVisualMode } from "../../vim-diff/cursor-state"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import { blockAnchor } from "../comments/block-anchor"
import { agentAnchorOf } from "./compose"
import type { AgentThreadsState } from "./state"
import { hasAgentThreads } from "./pr-thread"

export interface StartFromDiffDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  getVimState: () => VimCursorState
  setVimState: (next: VimCursorState) => void
  getLineMapping: () => DiffLineMapping
  getCommentScope: () => CommentScope
  render: () => void
  agentThreads: Pick<AgentThreadsState, "show" | "compose">
}

/**
 * `A` in the diff, beside `c` and `C` that start a comment: a new agent
 * thread on the cursor's line or the selection, anchored as the comment
 * composer anchors a comment, in the agent panel, which opens for it in
 * the human panel's place. False off a review with agent threads or off a
 * line, where `A` does nothing.
 */
export function startAgentThreadFromDiff(deps: StartFromDiffDeps): boolean {
  if (!hasAgentThreads(deps.getState())) return false
  const block = blockAnchor(deps.getLineMapping(), deps.getCommentScope())
  if (!block) return false
  const vimState = deps.getVimState()
  if (isVisualMode(vimState)) deps.setVimState(exitVisualMode(vimState))
  deps.setState((s) => {
    const closed = s.inlineCommentOverlay.open ? closeInlineCommentOverlay(s) : s
    return { ...closed, focusedPanel: "agent-threads" }
  })
  deps.agentThreads.show()
  deps.agentThreads.compose({ kind: "new", anchor: agentAnchorOf(block) })
  deps.render()
  return true
}
