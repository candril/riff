import type { CommentScope } from "../../diff-rows/comment-scope"
import { closeInlineCommentOverlay, type AppState } from "../../state"
import { exitVisualMode, isVisualMode } from "../../vim-diff/cursor-state"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import { blockAnchorOrBelowFold } from "../comments/block-anchor"
import type { ToastType } from "../../components/notification-model"
import type { FileContentState } from "../file-content/state"
import { agentAnchorOf, withAnchorContext } from "./compose"
import type { AgentThreadsState } from "./state"
import { hasAgentThreads } from "./pr-thread"
import type { AgentThreadAnchor } from "./types"

export interface StartFromDiffDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  getVimState: () => VimCursorState
  setVimState: (next: VimCursorState) => void
  getLineMapping: () => DiffLineMapping
  getCommentScope: () => CommentScope
  render: () => void
  toast: { show(message: string, type?: ToastType): void }
  agentThreads: Pick<AgentThreadsState, "show" | "compose" | "completeNewAnchor">
  /** Both versions of each loaded file, where the anchor's surrounding lines are read from. */
  fileContent?: Pick<FileContentState, "entry">
  loadFileContent?: (filename: string) => Promise<void>
}

/**
 * `A` in the diff, beside `c` and `C` that start a comment: a new agent
 * thread on the cursor's line or the selection, anchored as the comment
 * composer anchors a comment, in the agent panel, which opens for it in
 * the human panel's place. On a fold row it takes the first line below the
 * fold, in the same file. False, with a toast saying why, where it starts
 * nothing: a review without agent threads, or a row with no line to anchor.
 */
export function startAgentThreadFromDiff(deps: StartFromDiffDeps): boolean {
  if (!hasAgentThreads(deps.getState())) {
    deps.toast.show("No agent threads in this review", "info")
    return false
  }
  const vimState = deps.getVimState()
  const block = blockAnchorOrBelowFold(deps.getLineMapping(), deps.getCommentScope(), vimState.line, isVisualMode(vimState))
  if (!block) {
    deps.toast.show(isVisualMode(vimState) ? "No line in the selection for an agent thread" : "No line here for an agent thread: move onto one", "info")
    return false
  }
  if (isVisualMode(vimState)) deps.setVimState(exitVisualMode(vimState))
  deps.setState((s) => {
    const closed = s.inlineCommentOverlay.open ? closeInlineCommentOverlay(s) : s
    return { ...closed, focusedPanel: "agent-threads" }
  })
  deps.agentThreads.show()
  const bare = agentAnchorOf(block)
  const anchor = withAnchorContext(bare, sideLines(deps, bare))
  deps.agentThreads.compose({ kind: "new", anchor })
  deps.render()
  if (anchor.anchorHash && !anchor.anchorContext) addContextOnceRead(deps, anchor)
  return true
}


function sideLines(deps: StartFromDiffDeps, anchor: AgentThreadAnchor): string[] | null | undefined {
  const entry = deps.fileContent?.entry(anchor.filename)
  if (!entry || entry.loading || entry.error !== undefined) return undefined
  const text = anchor.side === "RIGHT" ? entry.newContent : entry.oldContent
  return text === null ? null : text.split("\n")
}

/** The diff draws a file before riff has read it whole; the context joins the anchor if it is read while the message is still being typed. */
function addContextOnceRead(deps: StartFromDiffDeps, anchor: AgentThreadAnchor): void {
  if (!deps.loadFileContent) return
  deps.loadFileContent(anchor.filename).then(
    () => {
      const completed = withAnchorContext(anchor, sideLines(deps, anchor))
      if (completed !== anchor) deps.agentThreads.completeNewAnchor(anchor, completed)
    },
    () => {}
  )
}
