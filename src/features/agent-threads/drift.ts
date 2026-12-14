import { findAnchoredLine } from "../../utils/line-drift"
import type { FileContentCache } from "../file-content/state"
import type { AgentThread, AgentThreadAnchor } from "./types"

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

/**
 * A file's lines on one side, as riff has read it: undefined while it has
 * not been read (or could not be), null where the file is not on that side.
 */
export type SideLines = (filename: string, side: "LEFT" | "RIGHT") => string[] | null | undefined

/**
 * The threads as the files read now: a moved thread's anchor at its new
 * line, a lost one marked. The stored anchor stays what it was; this is
 * only where riff draws it. A file not read yet leaves its threads where
 * they were stored.
 */
export function placeAgentThreads(threads: readonly AgentThread[], lines: SideLines): readonly AgentThread[] {
  let changed = false
  const placed = threads.map((thread) => {
    const anchor = thread.anchor
    if (!anchor?.anchorHash) return thread
    const read = lines(anchor.filename, anchor.side)
    if (read === undefined) return thread
    const drift = anchorDrift(anchor, read)
    if (drift.kind === "here" || drift.kind === "unchecked") return thread
    changed = true
    if (drift.kind === "lost") return { ...thread, placement: { kind: "lost" as const } }
    const { startLine: _, ...rest } = anchor
    return {
      ...thread,
      anchor: { ...rest, line: drift.line, ...(drift.startLine !== undefined ? { startLine: drift.startLine } : {}) },
      placement: { kind: "moved" as const, fromLine: anchor.line, ...(anchor.startLine !== undefined ? { fromStartLine: anchor.startLine } : {}) },
    }
  })
  return changed ? placed : threads
}

/** The files a thread's anchor can be checked against that riff has not read yet, each once. */
export function anchorFilesToRead(threads: readonly AgentThread[], read: (filename: string) => boolean): string[] {
  const files = new Set<string>()
  for (const thread of threads) {
    const anchor = thread.anchor
    if (anchor?.anchorHash && !read(anchor.filename)) files.add(anchor.filename)
  }
  return [...files]
}

/** Each side of the files in riff's content cache as lines, the way `placeAgentThreads` reads them. */
export function cachedSideLines(contents: FileContentCache): SideLines {
  const split = new Map<string, string[] | null>()
  return (filename, side) => {
    const entry = contents[filename]
    // An error says nothing about the line: it may be the network, not the file.
    if (!entry || entry.loading || entry.error !== undefined) return undefined
    const key = `${side}:${filename}`
    const known = split.get(key)
    if (known !== undefined) return known
    const text = side === "RIGHT" ? entry.newContent : entry.oldContent
    const lines = text === null ? null : text.split("\n")
    split.set(key, lines)
    return lines
  }
}
