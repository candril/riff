/**
 * Where a pending edit goes in a file as it reads at the head (spec 122,
 * Applying step 2): at its stored line when the head is the commit it was
 * made against, else wherever its replaced lines are found exactly once.
 * Nothing fuzzy: an edit whose lines are not found once does not apply.
 */

import { splitLines } from "../../utils/line-diff"
import type { Edit } from "./types"

export const DOES_NOT_APPLY = "does not apply"

export interface Placed {
  edit: Edit
  /** First replaced line at the head, 1-based; for an insertion, the line it goes above. */
  at: number
  /** Whether that is not the edit's stored line. */
  moved: boolean
}

export interface Unplaced {
  edit: Edit
  reason: string
}

export interface FilePlacement {
  /** The file with every placed edit written in; the input text when none was. */
  text: string
  placed: Placed[]
  unplaced: Unplaced[]
}

function matchesAt(lines: readonly string[], block: readonly string[], index: number): boolean {
  if (index < 0 || index + block.length > lines.length) return false
  return block.every((line, i) => lines[index + i] === line)
}

function locate(lines: readonly string[], edit: Edit, head: string): Placed | null {
  if (edit.base === head) {
    return matchesAt(lines, edit.before, edit.startLine - 1) ? { edit, at: edit.startLine, moved: false } : null
  }
  // An insertion replaces nothing, so on another head there is nothing to find it by.
  if (edit.before.length === 0) return null
  let found = -1
  for (let i = 0; i + edit.before.length <= lines.length; i++) {
    if (!matchesAt(lines, edit.before, i)) continue
    if (found >= 0) return null
    found = i
  }
  return found < 0 ? null : { edit, at: found + 1, moved: found + 1 !== edit.startLine }
}

/** An insertion occupies the gap above `at`; replaced lines their own range. Two edits on one spot clash. */
function overlaps(a: Placed, b: Placed): boolean {
  const aEnd = a.at + a.edit.before.length
  const bEnd = b.at + b.edit.before.length
  if (a.edit.before.length === 0 || b.edit.before.length === 0) {
    return a.at === b.at || (a.at > b.at && a.at < bEnd) || (b.at > a.at && b.at < aEnd)
  }
  return a.at < bEnd && b.at < aEnd
}

/** `text` null is a file the head does not have; only an insertion at its top lands there. */
export function placeEdits(text: string | null, edits: readonly Edit[], head: string): FilePlacement {
  const source = text ?? ""
  const lines = splitLines(source)
  const placed: Placed[] = []
  const unplaced: Unplaced[] = []
  for (const edit of edits) {
    const spot = locate(lines, edit, head)
    if (!spot || placed.some((other) => overlaps(other, spot))) {
      unplaced.push({ edit, reason: DOES_NOT_APPLY })
      continue
    }
    placed.push(spot)
  }
  if (placed.length === 0) return { text: source, placed, unplaced }

  const next = [...lines]
  for (const spot of [...placed].sort((a, b) => b.at - a.at)) {
    next.splice(spot.at - 1, spot.edit.before.length, ...spot.edit.after)
  }
  // A file that ended its last line keeps doing so; one that did not stays that way.
  const endsLine = source === "" || source.endsWith("\n")
  const written = next.length === 0 ? "" : next.join("\n") + (endsLine ? "\n" : "")
  return { text: written, placed, unplaced }
}
