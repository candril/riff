/**
 * A pending edit's new lines as rows of the diff (spec 122): drawn below the
 * line they follow, in the new half in split view, walked by the cursor like
 * any row. They are not in the file yet, so they carry no line number.
 */

import type { Edit } from "../features/edits/types"
import { movedNote, type DrawnEdit } from "../features/edits/drawn"
import type { DiffLine, GhostEdit } from "../vim-diff/types"

/**
 * The ghost rows each file draws, from the edits the diff shows. A pure
 * deletion writes nothing and only marks its lines; a hand edit's lines are
 * in the file already.
 */
export function ghostEditsOf(edits: readonly (Edit | DrawnEdit)[]): Map<string, GhostEdit[]> {
  const byFile = new Map<string, GhostEdit[]>()
  for (const edit of edits) {
    if (edit.kind !== "pending" || edit.after.length === 0) continue
    // An insertion's endLine is the line it goes below already; a replacement's is its last replaced line.
    const note = movedNote(edit)
    const ghost: GhostEdit = { id: edit.id, below: edit.endLine, lines: edit.after, ...(note ? { note } : {}) }
    byFile.set(edit.path, [...(byFile.get(edit.path) ?? []), ghost])
  }
  return byFile
}

const holdsNewLine = (line: DiffLine): boolean => line.type === "context" || line.type === "addition"

/**
 * `lines` with each ghost edit's rows inserted, every visual index renumbered.
 * An edit whose line is not shown (collapsed, folded or outside the hunks)
 * draws nothing: rows with nothing to hang off would say nothing of where
 * they go.
 */
export function insertGhostRows(lines: readonly DiffLine[], ghosts: ReadonlyMap<string, readonly GhostEdit[]>): DiffLine[] {
  if (ghosts.size === 0) return [...lines]
  const after = new Map<number, GhostEdit[]>()
  const before = new Map<number, GhostEdit[]>()
  const add = (into: Map<number, GhostEdit[]>, at: number, ghost: GhostEdit) => into.set(at, [...(into.get(at) ?? []), ghost])

  for (const [filename, edits] of ghosts) {
    for (const ghost of edits) {
      if (ghost.below === 0) {
        const first = lines.findIndex((line) => line.filename === filename && holdsNewLine(line) && line.newLineNum === 1)
        if (first >= 0) add(before, first, ghost)
        continue
      }
      // The last row of the line: a drawn diagram puts several rows on one source line.
      const anchor = lines.findLastIndex(
        (line) => line.filename === filename && holdsNewLine(line) && line.newLineNum === ghost.below
      )
      if (anchor >= 0) add(after, anchor, ghost)
    }
  }
  if (after.size === 0 && before.size === 0) return [...lines]

  const result: DiffLine[] = []
  const pushGhosts = (edits: readonly GhostEdit[] | undefined, anchor: DiffLine, anchorIndex: () => number) => {
    for (const ghost of edits ?? []) {
      ghost.lines.forEach((line, part) => {
        // The note trails the first row's text, two cells on, as the thread panel parts its notes.
        const note = part === 0 && ghost.note ? ghost.note : undefined
        const content = note ? `${line}  ${note}` : line
        result.push({
          visualIndex: result.length,
          type: "ghost",
          content,
          rawLine: `+${line}`,
          ...(note ? { ghostNoteAt: line.length + 2 } : {}),
          ...(anchor.fileIndex !== undefined ? { fileIndex: anchor.fileIndex } : {}),
          ...(anchor.filename !== undefined ? { filename: anchor.filename } : {}),
          editId: ghost.id,
          ghostPart: part,
          ghostAnchor: anchorIndex(),
        })
      })
    }
  }

  lines.forEach((line, index) => {
    // Rows above the file's first line hang off that line, which lands right after them.
    const ahead = before.get(index)
    if (ahead) {
      const count = ahead.reduce((sum, ghost) => sum + ghost.lines.length, 0)
      const anchorAt = result.length + count
      pushGhosts(ahead, line, () => anchorAt)
    }
    const at = result.length
    result.push({ ...line, visualIndex: at })
    pushGhosts(after.get(index), line, () => at)
  })
  return result
}
