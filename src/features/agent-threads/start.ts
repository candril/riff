import type { CommentScope } from "../../diff-rows/comment-scope"
import type { AppState } from "../../state"
import { exitVisualMode, isVisualMode } from "../../vim-diff/cursor-state"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import { blockAnchor } from "../comments/block-anchor"
import { agentAnchorOf } from "./compose"
import type { AgentThreadsState } from "./state"

export interface StartFromDiffDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  getVimState: () => VimCursorState
  setVimState: (next: VimCursorState) => void
  getLineMapping: () => DiffLineMapping
  getCommentScope: () => CommentScope
  render: () => void
  agentThreads: Pick<AgentThreadsState, "open" | "compose">
}

/**
 * `c` in the diff while the agent panel is open: a new agent thread on the
 * cursor's line or the selection, anchored as the comment composer anchors
 * a comment. False where the agent panel is not open or there is no line,
 * so `c` does what it does without it.
 */
export function startAgentThreadFromDiff(deps: StartFromDiffDeps): boolean {
  if (!deps.agentThreads.open() || deps.getState().appMode !== "pr") return false
  const block = blockAnchor(deps.getLineMapping(), deps.getCommentScope())
  if (!block) return false
  const vimState = deps.getVimState()
  if (isVisualMode(vimState)) deps.setVimState(exitVisualMode(vimState))
  deps.agentThreads.compose({ kind: "new", anchor: agentAnchorOf(block) })
  deps.setState((s) => ({ ...s, focusedPanel: "agent-threads" }))
  deps.render()
  return true
}
