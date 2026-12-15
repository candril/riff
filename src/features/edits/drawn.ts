/**
 * The edits the diff draws, each where drift found its lines (spec 122, P2):
 * a moved edit at its new place, carrying where it was for the `moved` note
 * on its first ghost row; a lost one not at all. The stored edit never
 * changes, only the copy the diff is handed.
 */

import type { EditPlacement } from "./drift"
import type { Edit } from "./types"

export interface DrawnEdit extends Edit {
  /** `startLine` is where drift found the lines in the file now, so no capture shift applies to a hand edit. */
  placed?: true
  /** Where the lines were when the edit was made, for an edit drift found elsewhere. */
  movedFrom?: { startLine: number; endLine: number }
}

/**
 * `isStale` is a pending edit made against another head: drawn only where
 * drift found its lines, since its stored numbers belong to that head.
 */
export function drawnEdits(
  edits: readonly Edit[],
  placement: (edit: Edit) => EditPlacement,
  isStale: (edit: Edit) => boolean
): DrawnEdit[] {
  const drawn: DrawnEdit[] = []
  for (const edit of edits) {
    const at = placement(edit)
    if (at.kind === "lost") continue
    if (at.kind === "unchecked") {
      if (!isStale(edit)) drawn.push(edit)
      continue
    }
    const shift = at.startLine - edit.startLine
    const moved = at.kind === "moved" ? { movedFrom: { startLine: at.fromStartLine, endLine: at.fromEndLine } } : {}
    drawn.push(
      edit.kind === "pending"
        ? { ...edit, startLine: edit.startLine + shift, endLine: edit.endLine + shift, placed: true, ...moved }
        : { ...edit, startLine: at.startLine, placed: true, ...moved }
    )
  }
  return drawn
}

const lineLabel = (from: number, to: number) => (to > from ? `:${from}-${to}` : `:${from}`)

/** `moved :3 → :5`, or nothing for an edit drawn where it was made. */
export function movedNote(edit: DrawnEdit): string | undefined {
  if (!edit.movedFrom) return undefined
  const span = edit.endLine - edit.startLine
  return `moved ${lineLabel(edit.movedFrom.startLine, edit.movedFrom.endLine)} → ${lineLabel(edit.startLine, edit.startLine + Math.max(span, 0))}`
}

/** What of the drawn edits the diff's rows depend on: a mapping built for another key is out of date. */
export function drawnEditsKey(edits: readonly DrawnEdit[]): string {
  return edits.map((edit) => `${edit.id}:${edit.startLine}:${edit.endLine}:${edit.movedFrom?.startLine ?? ""}`).join(",")
}
