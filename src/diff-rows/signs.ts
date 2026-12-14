import { colors, theme } from "../theme"
import { shownType } from "./shown-type"
import type { Comment } from "../types"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import { sideOf } from "./line-spans"
import type { Side } from "./rows"

export interface CommentSign {
  color: string
  side: Side
  /** `●` for a review comment, `◆` for an agent thread (spec 121), so the two read apart at a glance. */
  glyph: string
}

export const COMMENT_GLYPH = "●"
export const AGENT_GLYPH = "◆"

type SignedComment = Pick<Comment, "isThreadResolved" | "status" | "localEdit" | "kind">

function commentSignColor(comment: SignedComment): string {
  if (comment.isThreadResolved) return colors.commentResolved
  // No status to say: an agent thread never goes to GitHub. Mauve is in no other sign.
  if (comment.kind === "agent") return theme.mauve
  // Synced, but with an edit that has not gone up yet.
  if (comment.status === "synced" && comment.localEdit !== undefined) return theme.yellow
  if (comment.status === "synced") return theme.green
  if (comment.status === "pending") return theme.yellow
  return theme.blue
}

/**
 * The sign each commented line carries, keyed by the mapping's line. A line
 * has one cell for it, so where a review comment and an agent thread share
 * a line the review comment's sign is drawn: it is the one that can still
 * need publishing.
 */
export function commentSigns(mapping: DiffLineMapping, comments: readonly Comment[]): Map<number, CommentSign> {
  const signs = new Map<number, CommentSign>()
  for (const comment of comments) {
    const line = mapping.findLineForComment(comment)
    if (line === null) continue
    const agent = comment.kind === "agent"
    if (agent && signs.get(line)?.glyph === COMMENT_GLYPH) continue
    signs.set(line, {
      color: commentSignColor(comment),
      side: commentHalf(mapping, line, comment.side),
      glyph: agent ? AGENT_GLYPH : COMMENT_GLYPH,
    })
  }
  return signs
}

/**
 * The split half a comment on the mapping's `line` is drawn beside: a
 * context line is in both, so the comment's own side picks one; a line
 * drawn in one half only, a rendered row among them, has no other.
 */
export function commentHalf(mapping: DiffLineMapping, line: number, commentSide: Comment["side"]): Side {
  const shown = mapping.getLine(line)
  // A nested line sits in the half its inner side gives it (spec 116).
  const own = shown?.inner ? (shownType(shown) === "deletion" ? "old" : "new") : sideOf(mapping.allLines, line)
  if ((shown && shownType(shown) === "context" && !shown.rendered) || own === undefined) {
    return commentSide === "LEFT" ? "left" : "right"
  }
  return own === "old" ? "left" : "right"
}
