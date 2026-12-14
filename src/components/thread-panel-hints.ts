import type { Comment } from "../types"
import { extractCommentImages } from "../utils/comment-images"
import { commentHunk } from "../features/inline-comment-overlay/hunk"
import type { ThreadPanelInput } from "./thread-panel-model"
import { PANEL_PADDING_X } from "./thread-rows-estimate"

export type Hint = readonly [string, string]

/**
 * Where the rest of the panel's keys are listed: the hint a focused panel's
 * row always ends with. Made afresh for each model: the island's store
 * reconciles into the hints it holds, and would write the next row's hints
 * into one shared by every model.
 */
const more = (): Hint => ["g?", "more"]
const HINT_GAP = 2
/** The hint row's own inset, a column either side (`ThreadPanelView.tsx`). */
const HINT_ROW_PADDING_X = 1

const hintWidth = ([key, label]: Hint) => Bun.stringWidth(key) + 1 + Bun.stringWidth(label)

/**
 * The hints that fit `room` columns whole, in their order, which is how
 * much each matters here. A focused panel has more keys than any row holds,
 * so its row gives up hints from the end rather than cut one mid-word, and
 * always ends by saying where the rest are.
 */
export function fitHints(hints: readonly Hint[], room: number): Hint[] {
  const fitted: Hint[] = []
  let width = hintWidth(more())
  for (const hint of hints) {
    width += hintWidth(hint) + HINT_GAP
    if (width > room) break
    fitted.push(hint)
  }
  return [...fitted, more()]
}

/** The key hints for a panel `input.width` columns wide. */
export function threadPanelHints(
  input: Pick<ThreadPanelInput, "comments" | "focused" | "appMode" | "draft" | "openShelves" | "width">,
  highlighted: Comment | undefined
): Hint[] {
  const hints = hintsFor(input, highlighted)
  // Unfocused, the two hints are all the panel's keys there are.
  if (!input.focused) return hints
  return fitPanelHints(hints, input.width)
}

/** `hints` in the hint row of a thread panel `width` columns wide. */
export function fitPanelHints(hints: readonly Hint[], width: number): Hint[] {
  return fitHints(hints, width - 2 * (PANEL_PADDING_X + HINT_ROW_PADDING_X))
}

function hintsFor(
  input: Pick<ThreadPanelInput, "comments" | "focused" | "appMode" | "draft" | "openShelves">,
  highlighted: Comment | undefined
): Hint[] {
  if (input.focused && highlighted?.conversation) return conversationHints(highlighted)
  if (input.focused && highlighted?.shelf) return shelfHints(input.openShelves.has(highlighted.filename), input.draft.length > 0)
  const canSubmit = highlighted ? highlighted.status === "local" || highlighted.localEdit !== undefined : false
  const hasImages = highlighted
    ? extractCommentImages(highlighted.localEdit ?? highlighted.body).images.length > 0
    : false
  const hasCode = highlighted !== undefined && commentHunk(input.comments, highlighted.id) !== null
  return viewModeHints(
    canSubmit,
    input.comments.length > 0,
    input.focused,
    input.appMode,
    hasImages,
    hasCode,
    input.draft.length > 0
  )
}

/** A conversation entry has no code, no thread to resolve and nothing local to submit (spec 119). */
function conversationHints(highlighted: Comment): Hint[] {
  const hints: Hint[] = [["j/k", "nav"], ["Enter", "overview"], ["r", "reply"], ["+", "react"]]
  if (extractCommentImages(highlighted.body).images.length > 0) hints.push(["O", "image"])
  hints.push(["Ctrl-h", "diff"], ["Ctrl-e", "expand"], ["q", "close"])
  return hints
}

/** A shelf's row is no comment: all it can do is open or close, and be walked past. */
function shelfHints(open: boolean, hasDraft: boolean): Hint[] {
  return [["n", hasDraft ? "draft" : "new"], ["j/k", "nav"], ["za", open ? "close" : "open"], ["Ctrl-h", "diff"], ["Ctrl-e", "expand"], ["q", "close"]]
}

/** A different set focused vs unfocused, so the user always knows the next move. */
function viewModeHints(
  canSubmit: boolean,
  hasComments: boolean,
  focused: boolean,
  appMode: "local" | "pr",
  hasImages: boolean,
  hasCode: boolean,
  hasDraft: boolean
): Hint[] {
  if (!focused) {
    return [["Ctrl-l", "focus"], ["Ctrl-t", "close"]]
  }
  const hints: Hint[] = [["n", hasDraft ? "draft" : "new"]]
  if (hasComments) {
    hints.push(["j/k", "nav"], ["za", "fold"], ["r", "reply"], ["e", "edit"], ["d", "del"], ["x", "resolve"], ["o", "open"])
    if (hasCode) hints.push(["c", "code"])
    if (hasImages) hints.push(["O", "image"])
    // Nothing to submit to in local mode; the key is a no-op there.
    if (canSubmit && appMode === "pr") hints.push(["S", "submit"])
  }
  hints.push(["Ctrl-h", "diff"], ["Ctrl-e", "expand"], ["q", "close"])
  return hints
}
