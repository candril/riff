/**
 * The code a comment was written against (spec 060).
 *
 * GitHub sends every review comment the `diff_hunk` it was made on, and riff
 * has been storing it all along. For an outdated comment that hunk is the
 * only copy of the code anywhere in the session: the diff shows the file as
 * it is now, and the lines the comment objected to are gone from it.
 */

import type { Comment } from "../../types"

export interface CommentHunk {
  /** The stored hunk, `@@` header and all. */
  hunk: string
  filename: string
  /** The line the comment was made on, as its author saw it. */
  line: number
  /** Whether the thread has drifted off the current head. */
  outdated: boolean
  /** True when the hunk came from the thread's root rather than this reply. */
  fromRoot: boolean
}

/**
 * The hunk to show for a comment, or nothing when there is none.
 *
 * A reply carries no hunk of its own — GitHub attaches one to the comment
 * that opened the thread — so a reply borrows the root's, which is the code
 * the whole conversation is about anyway.
 */
export function commentHunk(comments: readonly Comment[], id: string): CommentHunk | null {
  const comment = comments.find((candidate) => candidate.id === id)
  if (!comment) return null

  const root = comment.inReplyTo
    ? comments.find((candidate) => candidate.id === comment.inReplyTo)
    : undefined
  const source = comment.diffHunk?.trim() ? comment : root?.diffHunk?.trim() ? root : null
  if (!source?.diffHunk) return null

  return {
    hunk: source.diffHunk,
    filename: source.filename,
    line: source.line,
    outdated: source.outdated ?? root?.outdated ?? false,
    fromRoot: source !== comment,
  }
}

/** One row of the code a thread is on, as its hunk has it. */
export interface AnchoredLine {
  /** The line's number on the comment's side; null for a row of the other side. */
  number: number | null
  sign: "+" | "-" | " "
  text: string
}

/** The most rows of code the panel draws under a thread: a longer range shows its end. */
export const ANCHORED_LINES = 3

/**
 * The lines a thread is anchored on, read off the hunk stored with its
 * first comment: the hunk ends at the commented line, so they are its last
 * rows, one for a comment on a line and as many as the range for one on a
 * block, up to `ANCHORED_LINES`. Empty when no hunk was stored.
 */
export function anchoredLines(root: Comment): AnchoredLine[] {
  const hunk = (root.diffHunk ?? "").replace(/\n+$/, "")
  if (hunk === "") return []
  const rows = hunk.split("\n").filter((row) => !row.startsWith("@@") && !row.startsWith("\\"))
  const span = root.startLine !== undefined && root.startLine < root.line ? root.line - root.startLine + 1 : 1
  const own = root.side === "LEFT" ? "-" : "+"
  const lines: AnchoredLine[] = []
  let number = root.line
  // Upward from the commented line: a row of the other side lies between
  // two of the range without being one of them.
  for (let i = rows.length - 1, onSide = 0; i >= 0 && lines.length < ANCHORED_LINES && onSide < span; i--) {
    const row = rows[i]!
    const sign = row[0] === "+" || row[0] === "-" ? row[0] : " "
    const counts = sign === " " || sign === own
    lines.unshift({ number: counts ? number-- : null, sign, text: row.slice(1) })
    if (counts) onSide++
  }
  return lines
}
