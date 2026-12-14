import { closeInlineCommentOverlay } from "../state"
import type { AppKeyContext } from "./key-context"

type Deps = Pick<AppKeyContext, "getState" | "setState" | "render" | "codePeek" | "composerPickers" | "chat" | "agentThreads">

/**
 * Esc from the view beside them: the thread panel (or the agent panel in its place) goes first, then the chat
 * column, one per press, whichever has the focus. A composing panel never
 * gets here: its composer takes every key, Esc included, and keeps the draft.
 * True when one closed.
 */
export function closeSidePanel(deps: Deps): boolean {
  const state = deps.getState()
  if (state.inlineCommentOverlay.open) {
    deps.codePeek.close()
    deps.setState(closeInlineCommentOverlay)
    deps.composerPickers.clear()
    deps.render()
    return true
  }
  if (deps.agentThreads?.open()) {
    deps.agentThreads.hide()
    if (state.focusedPanel === "agent-threads") deps.setState((s) => ({ ...s, focusedPanel: "diff" }))
    deps.render()
    return true
  }
  if (deps.chat.column.open()) {
    deps.chat.column.hide()
    if (state.focusedPanel === "chat") deps.setState((s) => ({ ...s, focusedPanel: "diff" }))
    deps.render()
    return true
  }
  return false
}
