import { colors, theme } from "../theme"
import { shownType } from "./shown-type"
import type { Comment } from "../types"
import { closedThread } from "../utils/threads"
import type { Edit } from "../features/edits/types"
import { markedLines } from "../features/edits/marked-lines"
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

type SignedComment = Pick<Comment, "isThreadResolved" | "hidden" | "status" | "localEdit" | "kind">

function commentSignColor(comment: SignedComment): string {
  if (closedThread(comment)) return colors.commentResolved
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

/** The edit sign (spec 122): peach, the colour no comment sign uses. */
export const EDIT_GLYPH = "✎"
const EDIT_SIGN: CommentSign = { color: theme.peach, side: "right", glyph: EDIT_GLYPH }
/** An edit handed to opencode: teal, which no other sign uses; green once a hand edit it took ended ✅. */
const WITH_OPENCODE_SIGN: CommentSign = { ...EDIT_SIGN, color: theme.teal }
const VERIFIED_SIGN: CommentSign = { ...EDIT_SIGN, color: theme.green }

function editSign(edit: Edit): CommentSign {
  if (edit.opencode?.verified) return VERIFIED_SIGN
  return edit.opencode ? WITH_OPENCODE_SIGN : EDIT_SIGN
}

/**
 * The edit sign on each line an edit the diff draws touches: a pending
 * edit's replaced lines and its ghost rows, a hand edit's written lines.
 * Pass only the edits drawn (not the stale ones).
 */
export function editSigns(mapping: DiffLineMapping, edits: readonly Edit[]): Map<number, CommentSign> {
  const signs = new Map<number, CommentSign>()
  if (edits.length === 0) return signs
  const mark = (path: string, first: number, count: number, sign: CommentSign) => {
    for (let n = first; n < first + count; n++) {
      const line = mapping.findVisualLineForFileLine(path, n, "new")
      if (line !== null) signs.set(line, sign)
    }
  }
  const marked = markedLines(edits)
  for (const edit of edits) {
    const span = marked.get(edit.id)!
    mark(edit.path, span.first, span.count, editSign(edit))
  }
  const pending = new Map(edits.filter((edit) => edit.kind === "pending").map((edit) => [edit.id, editSign(edit)]))
  mapping.allLines.forEach((line, index) => {
    const sign = line.type === "ghost" && line.editId ? pending.get(line.editId) : undefined
    if (sign) signs.set(index, sign)
  })
  return signs
}

/** The comment signs over the edit signs: a comment can still need publishing, an edit shows in its ghost rows anyway. */
export function diffSigns(
  mapping: DiffLineMapping,
  comments: readonly Comment[],
  edits: readonly Edit[] = []
): Map<number, CommentSign> {
  const signs = editSigns(mapping, edits)
  for (const [line, sign] of commentSigns(mapping, comments)) signs.set(line, sign)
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
