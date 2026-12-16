import { contextRegion, type ContextRegion } from "../../utils/anchor-context"
import { findAnchoredLine } from "../../utils/line-drift"
import { hashLine } from "../../utils/line-hash"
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
  | { kind: "changed"; line: number; startLine?: number }
  | { kind: "lost" }
  | { kind: "unchecked" }

/**
 * Re-places a thread on the file as it reads now, the way local notes are
 * (spec 086).
 *
 * An anchor that kept the lines around it (`anchorContext`) is first looked
 * for between them, which is what a diff from the file it was anchored on
 * would say replaced it: its line there is `here` or `moved`; other lines
 * there are the change made to it, `changed`, the thread following them;
 * nothing there means the change deleted it, `lost`. Where the context is
 * not found either, and for an anchor without it, the line alone is looked
 * for nearby, and is `lost` where it is not.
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

  if (anchor.anchorContext) {
    const region = contextRegion(anchor.anchorContext, anchor.startLine ?? anchor.line, anchor.line, lines)
    if (region) return driftInRegion(anchor, anchor.anchorHash, region, lines)
  }

  const at = findAnchoredLine(anchor.line, anchor.anchorHash, lines)
  if (at === null) return { kind: "lost" }
  return placedAt(anchor, at)
}

function placedAt(anchor: AgentThreadAnchor, at: number): AnchorDrift {
  if (at === anchor.line) return { kind: "here" }
  if (anchor.startLine === undefined) return { kind: "moved", line: at }
  const span = anchor.line - anchor.startLine
  return { kind: "moved", line: at, startLine: Math.max(1, at - span) }
}

function driftInRegion(anchor: AgentThreadAnchor, hash: string, region: ContextRegion, lines: readonly string[]): AnchorDrift {
  if (region.endLine < region.startLine) return { kind: "lost" }
  // The last match, as the anchor is a range's last line.
  for (let at = region.endLine; at >= region.startLine; at--) {
    if (hashLine(lines[at - 1] ?? "") === hash) return placedAt(anchor, at)
  }
  if (region.startLine === region.endLine) return { kind: "changed", line: region.endLine }
  return { kind: "changed", line: region.endLine, startLine: region.startLine }
}

/**
 * A file's lines on one side, as riff has read it: undefined while it has
 * not been read (or could not be), null where the file is not on that side.
 */
export type SideLines = (filename: string, side: "LEFT" | "RIGHT") => string[] | null | undefined

/**
 * The threads as the files read now: a moved thread's anchor at its new
 * line, a changed one's on the lines that replaced it, a lost one marked. The stored anchor stays what it was; this is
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
      placement: { kind: drift.kind, fromLine: anchor.line, ...(anchor.startLine !== undefined ? { fromStartLine: anchor.startLine } : {}) },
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
