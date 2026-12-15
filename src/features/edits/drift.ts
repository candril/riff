/**
 * Where an edit's lines are in the file as riff has it now (spec 122, P2
 * Drift), the way agent threads follow theirs (`utils/line-drift.ts`). The
 * stored edit never changes: this is only where riff draws it and whether
 * it can still apply.
 */

import { findAnchoredBlock } from "../../utils/line-drift"
import { hashLines } from "../../utils/line-hash"
import { splitLines } from "../../utils/line-diff"
import type { FileContentCache } from "../file-content/state"
import type { Edit } from "./types"

/**
 * `startLine..endLine` (1-based, inclusive) are the lines the edit is
 * about in the file as it reads now: a pending edit's replaced lines at the
 * loaded head (an insertion has `endLine === startLine - 1` and goes below
 * `endLine`), a hand edit's written lines in the working copy.
 *
 * `unchecked` is an edit with nothing to look for (a pending insertion
 * replaces no line, a hand deletion wrote none) or a file riff has not read:
 * the stored lines are all there is.
 */
export type EditPlacement =
  | { kind: "here"; startLine: number; endLine: number }
  | { kind: "moved"; startLine: number; endLine: number; fromStartLine: number; fromEndLine: number }
  | { kind: "lost" }
  | { kind: "unchecked"; startLine: number; endLine: number }

/** The lines that identify the edit in the file now: what it replaces (pending) or what it wrote (hand). */
function anchorLines(edit: Edit): readonly string[] {
  return edit.kind === "pending" ? edit.before : edit.after
}

function storedRange(edit: Edit): { startLine: number; endLine: number } {
  return { startLine: edit.startLine, endLine: edit.startLine + anchorLines(edit).length - 1 }
}

/**
 * `fileLines` is the file at the loaded head (pending) or in the working
 * copy (hand), split with `splitLines`; null when the file is not there,
 * undefined while riff has not read it.
 *
 * A hand edit is looked for from its baseline line, so a later hunk of a
 * capture that changed the line count above it reads as moved by that
 * much: hand edits are only marks, and the mark goes where the lines are.
 */
export function editPlacement(edit: Edit, fileLines: readonly string[] | null | undefined): EditPlacement {
  const block = anchorLines(edit)
  const stored = storedRange(edit)
  if (fileLines === undefined || block.length === 0) return { kind: "unchecked", ...stored }
  if (fileLines === null) return { kind: "lost" }
  // The pending kind stores the hash; a hand edit's written lines are hashed the same way here.
  const hash = edit.kind === "pending" ? edit.beforeHash : hashLines(block)
  const at = findAnchoredBlock(edit.startLine, hash, block.length, fileLines)
  if (at === null) return { kind: "lost" }
  if (at === edit.startLine) return { kind: "here", ...stored }
  return {
    kind: "moved",
    startLine: at,
    endLine: at + block.length - 1,
    fromStartLine: stored.startLine,
    fromEndLine: stored.endLine,
  }
}

/** A file's lines as riff has read them: undefined while not read (or unreadable), null where the file is gone. */
export type EditFileLines = (path: string) => readonly string[] | null | undefined

/** Every edit's placement, by id. */
export function placeEdits(edits: readonly Edit[], lines: EditFileLines): Readonly<Record<string, EditPlacement>> {
  const placement: Record<string, EditPlacement> = {}
  for (const edit of edits) placement[edit.id] = editPlacement(edit, lines(edit.path))
  return placement
}

/**
 * The new side of riff's content cache: the loaded head on a PR, the working
 * copy in local mode, which is where pending and hand edits are looked for.
 */
export function cachedNewLines(contents: FileContentCache): EditFileLines {
  const split = new Map<string, readonly string[] | null>()
  return (path) => {
    const entry = contents[path]
    // An error says nothing about the lines: it may be the network, not the file.
    if (!entry || entry.loading || entry.error !== undefined) return undefined
    const known = split.get(path)
    if (known !== undefined) return known
    const lines = entry.newContent === null ? null : splitLines(entry.newContent)
    split.set(path, lines)
    return lines
  }
}

/** The files an edit is on that riff has not read yet, each once. */
export function editFilesToRead(edits: readonly Edit[], read: (path: string) => boolean): string[] {
  return [...new Set(edits.filter((edit) => anchorLines(edit).length > 0 && !read(edit.path)).map((edit) => edit.path))]
}
