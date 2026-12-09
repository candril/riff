import { getInlineCommentOverlayDisplayOrder, type AppState } from "../../state"
import type { Comment } from "../../types"
import { threadRootId } from "../../utils/threads"

/**
 * The thread the open panel has highlighted, as its root: a reply carries
 * no range of its own, and the root is the state's own object, so a draw
 * that hands it on changes nothing until the highlight moves.
 */
export function highlightedThread(state: AppState): Comment | null {
  const overlay = state.inlineCommentOverlay
  if (!overlay.open) return null
  const highlighted = getInlineCommentOverlayDisplayOrder(state)[overlay.highlightedIndex]
  // The PR's conversation is on no line (spec 119), and a shelf's row is no thread.
  if (!highlighted || highlighted.conversation || highlighted.shelf) return null
  const rootId = threadRootId(state.comments, highlighted.id) ?? highlighted.id
  return state.comments.find((comment) => comment.id === rootId) ?? highlighted
}
