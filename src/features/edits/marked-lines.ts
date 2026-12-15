import type { Edit } from "./types"

export type MarkedLines = Map<string, { first: number; count: number }>

/**
 * The new-side lines each edit marks: a pending edit's replaced lines, a
 * hand edit's written ones (numbered past what earlier hunks of its capture
 * added or took away, as the file reads now). An insertion marks none.
 */
export function markedLines(edits: readonly Edit[]): MarkedLines {
  const marked: MarkedLines = new Map()
  const shifts = new Map<string, number>()
  const byStart = [...edits].sort((a, b) => a.startLine - b.startLine)
  for (const edit of byStart) {
    if (edit.kind === "pending") {
      marked.set(edit.id, { first: edit.startLine, count: edit.endLine - edit.startLine + 1 })
      continue
    }
    const shift = shifts.get(edit.capture) ?? 0
    marked.set(edit.id, { first: edit.startLine + shift, count: edit.after.length })
    shifts.set(edit.capture, shift + edit.after.length - edit.before.length)
  }
  return marked
}

