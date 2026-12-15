/**
 * Diff View input handling.
 *
 * Handles input when the diff view is focused. Most vim-like navigation
 * is delegated to the vim handler; this handles additional commands.
 */

import type { KeyEvent } from "@opentui/core"
import type { AppState } from "../../state"
import type { Comment } from "../../types"
import type { CursorView, VimCursorState } from "../../vim-diff/types"
import { VimMotionHandler, type KeyEvent as VimKeyEvent } from "../../vim-diff/motion-handler"
import type { SearchHandler } from "../../vim-diff/search-handler"
import type { SearchState } from "../../vim-diff/search-state"
import type { FlashHandler } from "../../vim-diff/flash-handler"
import { exitVisualMode, isVisualMode } from "../../vim-diff/cursor-state"

export interface DiffViewInputContext {
  readonly state: AppState
  // Vim state management
  getVimState: () => VimCursorState
  setVimState: (state: VimCursorState) => void
  // Vim handler for navigation
  vimHandler: VimMotionHandler
  // Cursor view
  cursorView: CursorView
  // Search
  searchState: SearchState
  searchHandler: SearchHandler
  // Flash jump (spec 022)
  flashHandler: FlashHandler
  // Get current comment at cursor
  getCurrentComment: () => Comment | null
  // Handlers
  handleAddComment: () => void
  /** `raw` keeps the +/- gutter; otherwise the code is copied as it reads. */
  handleYank: (options: { raw: boolean }) => void
  handleExpandDivider: () => void
  /** Esc past visual mode and the search: the thread panel, then the chat column. True when one closed. */
  closeSidePanel: () => boolean
  /** Esc with nothing else to dismiss — leave single-file view. */
  showAllFiles: () => void
  /** Esc after that — leave the commit the diff is scoped to. */
  showAllCommits: () => void
  handleToggleViewed: (advanceToNext: boolean) => void
  handleSubmitSingleComment: (comment: Comment) => void
  /** spec 039: open the inline comment overlay. `view` requires an
   *  existing thread on the cursor's anchor; `compose` only requires
   *  the line to be commentable. Returns true when the overlay opened. */
  handleOpenInlineOverlay: (mode: "view" | "compose") => boolean
  /** `A`: a new agent thread on the cursor's line or the selection (spec 121); false where none can start. */
  handleStartAgentThread?: () => boolean
  /** `X`: drop the edit at the cursor after a confirm (spec 122); false on a row no edit touches. */
  handleDropEdit?: () => boolean
  /** Open the panel in view mode with no specific anchor — used when the
   *  cursor is off a commentable line so the user still sees the file's
   *  existing threads. */
  handleOpenPanelView: () => void
}

/**
 * Handle input when diff view is focused.
 * Returns true if the key was handled, false otherwise.
 */
export function handleInput(
  key: KeyEvent,
  ctx: DiffViewInputContext
): boolean {
  if (ctx.state.viewMode !== "diff" || ctx.state.focusedPanel !== "diff") {
    return false
  }

  // Convert KeyEvent to VimKeyEvent format
  const vimKey: VimKeyEvent = {
    name: key.name,
    sequence: key.sequence,
    ctrl: key.ctrl,
    shift: key.shift,
  }

  // Let vim handler try first
  if (ctx.vimHandler.handleKey(vimKey)) {
    return true
  }

  // `y` yanks the selection — its exact characters when it is charwise —
  // or the cursor's line in normal mode. `Y` yanks whole rows with their
  // diff markers intact.
  if ((key.name === "y" || key.name === "Y") && !key.ctrl) {
    key.preventDefault()
    ctx.handleYank({ raw: key.shift || key.name === "Y" })
    return true
  }

  // `c` opens the comments panel and starts a new comment, anchored on
  // the cursor's line or — with a selection — its first commentable
  // line. `C` is the $EDITOR route. preventDefault stops
  // the textarea (focused during the sync re-render) from also seeing
  // this keystroke.
  if (key.name === "c" && !key.ctrl) {
    key.preventDefault()
    if (!ctx.handleOpenInlineOverlay("compose")) {
      ctx.handleAddComment()
    }
    return true
  }

  if ((key.name === "A" || (key.name === "a" && key.shift)) && !key.ctrl) {
    key.preventDefault()
    ctx.handleStartAgentThread?.()
    return true
  }

  // Handle Enter: show inline overlay if comments exist, otherwise
  // expand/collapse dividers (spec 039).
  if (key.name === "return" || key.name === "enter") {
    if (!ctx.handleOpenInlineOverlay("view")) {
      ctx.handleExpandDivider()
    }
    return true
  }

  // `X` drops the edit at the cursor (spec 122); `x` below is viewed.
  if ((key.name === "X" || (key.name === "x" && key.shift)) && !key.ctrl) {
    if (!ctx.handleDropEdit?.()) return false
    key.preventDefault()
    return true
  }

  // `x` toggles the file's viewed status and moves on. `v` and `V` are the
  // visual modes (spec 055), handled by the vim handler above.
  if (key.name === "x" && !key.shift && !key.ctrl) {
    ctx.handleToggleViewed(true)
    return true
  }

  // Handle escape to exit visual mode OR clear search
  if (key.name === "escape") {
    const vimState = ctx.getVimState()
    if (isVisualMode(vimState)) {
      ctx.setVimState(exitVisualMode(vimState))
      ctx.cursorView.updateCursor(ctx.getVimState())
      return true
    }
    // Clear search highlights (if any)
    if (ctx.searchState.pattern) {
      ctx.searchHandler.clearSearch()
      return true
    }
    // Then the panels beside the diff, though the diff has the focus.
    if (ctx.closeSidePanel()) return true
    // Nothing transient left to dismiss: back out of single-file view, the
    // shortcut the action menu has always advertised for "Show All Files".
    if (ctx.state.selectedFileIndex !== null) {
      ctx.showAllFiles()
      return true
    }
    // And then out of a single commit's slice of the diff, the widest of
    // the three scopes — the header names Esc as the way back.
    if (ctx.state.viewingCommit !== null) {
      ctx.showAllCommits()
      return true
    }
  }

  // Handle '/' for forward search
  if ((key.name === "/" || key.sequence === "/") && !key.ctrl) {
    // Opening the prompt focuses its input in this same keypress, so without
    // this the `/` itself would be typed into it.
    key.preventDefault()
    ctx.searchHandler.startSearch("forward")
    return true
  }

  // Handle '?' for backward search
  if ((key.name === "?" || key.sequence === "?") && !key.ctrl) {
    key.preventDefault()
    ctx.searchHandler.startSearch("backward")
    return true
  }

  // Handle '*' for word under cursor search (forward)
  if (key.sequence === "*" || (key.name === "8" && key.shift)) {
    ctx.searchHandler.searchWordUnderCursor("forward")
    return true
  }

  // Handle '#' for word under cursor search (backward)
  if (key.sequence === "#" || (key.name === "3" && key.shift)) {
    ctx.searchHandler.searchWordUnderCursor("backward")
    return true
  }

  // `n` / `N` walk the matches — reviving the last pattern when Escape has
  // already cleared its highlights.
  if (key.name === "n" && !key.ctrl) {
    ctx.searchHandler.jumpToMatch(key.shift ? "prev" : "next")
    return true
  }

  // `s` enters flash jump mode (spec 022). Checked after the vim handler
  // so it can't shadow a motion, and before `S` below, which submits.
  if (key.name === "s" && !key.shift && !key.ctrl && !key.meta) {
    key.preventDefault()
    ctx.flashHandler.start()
    return true
  }

  // Handle 'S' for submit comment (local or edited synced)
  if (key.name === "s" && key.shift) {
    const currentComment = ctx.getCurrentComment()
    if (currentComment) {
      if (currentComment.status === "local" || currentComment.localEdit !== undefined) {
        ctx.handleSubmitSingleComment(currentComment)
      }
    }
    return true
  }

  return false
}
