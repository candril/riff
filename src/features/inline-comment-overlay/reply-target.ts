import type { AppState } from "../../state"
import type { Comment } from "../../types"
import { threadComments } from "../../utils/threads"

/** The thread a reply answers: its first comment, which says where it is and whose it is, and its last, which the reply follows. */
export interface ReplyTarget {
  root: Comment
  last: Comment
}

/**
 * The thread the open composer is answering, or null when it writes
 * anything else. Looked up among all comments, since the panel's filter can
 * leave out the thread a reply was started on. A reply to the PR's
 * conversation answers no thread: GitHub has only more comments there, and
 * the composer quotes the one answered in its text (spec 119).
 */
export function replyTargetOf(state: AppState): ReplyTarget | null {
  const overlay = state.inlineCommentOverlay
  if (!overlay.open || overlay.mode !== "compose" || overlay.replyTo === undefined || overlay.conversation) return null
  const thread = threadComments(state.comments, overlay.replyTo)
  const root = thread[0]
  return root ? { root, last: thread[thread.length - 1]! } : null
}
