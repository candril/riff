import { theme } from "../theme"
import type { DiffLine } from "../vim-diff/types"

/**
 * A line whose tint does not say what changed it shows that in the gutter
 * instead: its number in the change's colour, and a bar in the cell after
 * it. A nested line's tint is the inner diff's (spec 116); a line
 * difftastic paired with its other version has no tint at all, so its
 * changed tokens are the only colour on it (spec 120).
 */
export function outerChangeFg(line: DiffLine | undefined): string | undefined {
  const change = gutterChange(line)
  if (change === "addition") return theme.green
  if (change === "deletion") return theme.red
  return undefined
}

export const OUTER_CHANGE_BAR = "▌"

export function outerChangeBar(line: DiffLine | undefined): string {
  return gutterChange(line) ? OUTER_CHANGE_BAR : " "
}

function gutterChange(line: DiffLine | undefined): "addition" | "deletion" | undefined {
  if (line?.outerChange) return line.outerChange
  if (line?.structuralPaired && (line.type === "addition" || line.type === "deletion")) return line.type
  return undefined
}
