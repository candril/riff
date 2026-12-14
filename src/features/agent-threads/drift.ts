import { findAnchoredLine } from "../../utils/line-drift"
import type { AgentThreadAnchor } from "./types"

/**
 * Where an agent thread's anchor sits once the PR's head has moved.
 *
 * `unchecked` is an anchor with no hash: nothing says what the line read, so
 * there is no evidence either way and the stored line is all there is.
 */
export type AnchorDrift =
  | { kind: "here" }
  | { kind: "moved"; line: number; startLine?: number }
  | { kind: "lost" }
  | { kind: "unchecked" }

/**
 * Re-places a thread on the file as it reads now, the way local notes are
 * (spec 086).
 *
 * `lines` is the file on the anchor's side: the PR head for a RIGHT anchor,
 * the base for a LEFT one. A LEFT anchor is on a removed or context line of
 * the old file, which the head no longer contains, so looking for it there
 * would call every removed-line thread lost; the caller passes the base
 * instead, and a removal the new head no longer makes shows as the line
 * missing from the diff, not here. Null `lines` means the file is gone on
 * that side.
 *
 * Only the last line is hashed, so a range moves as a block: its start keeps
 * the same distance above the end.
 */
export function anchorDrift(anchor: AgentThreadAnchor, lines: string[] | null): AnchorDrift {
  if (!anchor.anchorHash) return { kind: "unchecked" }
  if (!lines) return { kind: "lost" }

  const at = findAnchoredLine(anchor.line, anchor.anchorHash, lines)
  if (at === null) return { kind: "lost" }
  if (at === anchor.line) return { kind: "here" }

  if (anchor.startLine === undefined) return { kind: "moved", line: at }
  const span = anchor.line - anchor.startLine
  return { kind: "moved", line: at, startLine: Math.max(1, at - span) }
}
