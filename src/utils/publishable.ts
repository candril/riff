/**
 * Which local comments may leave the machine.
 *
 * A thread can be resolved locally with `x` before anything is synced. That
 * is how a local review says "done" — Claude fixed it, or the author changed
 * their mind — and a resolved-before-publish thread must never reach GitHub,
 * not through a review, a sync, or a single-comment post.
 */

import type { Comment } from "../types"

/**
 * True when the thread this comment belongs to was resolved while still
 * local. Replies inherit the state of their root; a reply whose root is
 * missing is treated as its own root.
 */
export function isLocallyResolved(comment: Comment, all: Comment[]): boolean {
  const root = comment.inReplyTo
    ? (all.find((c) => c.id === comment.inReplyTo) ?? comment)
    : comment
  return root.status === "local" && root.isThreadResolved === true
}

/**
 * True for a comment GitHub could never anchor: one written against code no
 * diff is showing (spec 085). It is refused here rather than at the API,
 * which answers 422 and loses the note.
 */
export function isNote(comment: Comment): boolean {
  return comment.kind === "note"
}

/**
 * True for a comment in an agent thread (spec 121), or a reply to one: the
 * thread is a conversation with an agent, and nothing in it is published.
 * The root decides, so a reply missing its own kind cannot slip out.
 */
export function isAgentComment(comment: Comment, all: Comment[]): boolean {
  if (comment.kind === "agent") return true
  if (!comment.inReplyTo) return false
  return all.find((c) => c.id === comment.inReplyTo)?.kind === "agent"
}

/** Local comments still open — the ones a review, sync or Claude should see. */
export function publishableLocalComments(all: Comment[]): Comment[] {
  return all.filter(
    (c) =>
      c.status === "local" && !isNote(c) && !isAgentComment(c, all) && !isLocallyResolved(c, all),
  )
}

/**
 * What the review preview lists: root comments that are local or already
 * pending on GitHub, minus anything resolved locally.
 */
export function reviewCandidates(all: Comment[]): Comment[] {
  return all.filter(
    (c) =>
      (c.status === "local" || c.status === "pending") &&
      !c.inReplyTo &&
      !isAgentComment(c, all) &&
      !isLocallyResolved(c, all),
  )
}
