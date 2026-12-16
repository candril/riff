/**
 * Edits made from riff in `$EDITOR` (spec 122): each one hunk of one capture,
 * kept under the review key. A pending edit waits to be applied to a PR; a
 * hand edit only marks lines nvim wrote into the local working copy.
 */

/** `pending` on a PR, applied with the batch; `hand` in local mode, only a mark. */
export type EditKind = "pending" | "hand"

/** A pending edit that did not apply stays stored as `failed`, with why. */
export type EditState = { kind: "pending" } | { kind: "failed"; reason: string }

/**
 * One hunk with zero context, against the baseline. `startLine..endLine` are
 * the replaced lines (1-based, inclusive); an insertion replaces none and has
 * `endLine === startLine - 1`, sitting below line `endLine`.
 */
export interface EditHunk {
  startLine: number
  endLine: number
  before: string[]
  after: string[]
}

export interface Edit extends EditHunk {
  id: string
  kind: EditKind
  /** Repo-relative, as the diff names the file. */
  path: string
  /** The head sha the edit was made against (pending), or `@`'s change id (hand). */
  base: string
  /** `hashLines(before)`, for drift (P2) and for telling a hand edit still reads as recorded. */
  beforeHash: string
  /** One nvim session: the edits of one capture share it and replace each other's file together. */
  capture: string
  /** ISO time the capture was kept. */
  created: string
  state: EditState
  /** Handed to opencode to verify (spec 122, Verified by opencode); absent while riff alone has it. */
  opencode?: EditVerification
}

/**
 * The agent thread an edit was handed to, to apply, build and test (a
 * pending edit, then pushed) or to build and test in the working copy (a
 * hand edit). `verified` is set once that thread ended ✅ on a hand edit;
 * a pending one leaves the store then, once the head carries it.
 */
export interface EditVerification {
  thread: string
  verified?: boolean
}
