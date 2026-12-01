import type { Comment } from "../types"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import type { Side } from "./rows"
import { commentHalf } from "./signs"

export type ThreadAnchor = Pick<Comment, "filename" | "line" | "startLine" | "side">

/**
 * The lines the thread panel's highlighted thread is written on, keyed by
 * the mapping's line, with the half each is drawn in. A multi-line comment
 * covers its whole range; a removal interleaved with a RIGHT range has no
 * new line number, so it stays out of it.
 */
export function threadLines(mapping: DiffLineMapping, thread: ThreadAnchor | null): ReadonlyMap<number, Side> {
  const lines = new Map<number, Side>()
  if (!thread) return lines
  const first = thread.startLine ?? thread.line
  mapping.allLines.forEach((line, index) => {
    if (line.filename !== thread.filename) return
    const number = thread.side === "LEFT" ? line.oldLineNum : line.newLineNum
    if (number === undefined || number < first || number > thread.line) return
    lines.set(index, commentHalf(mapping, index, thread.side))
  })
  return lines
}
