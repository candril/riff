import { theme } from "../theme"
import type { DiffLine } from "../vim-diff/types"

/**
 * A line whose tint does not say what changed it shows that in the gutter
 * instead: its number in the change's colour. A nested line's tint is the
 * inner diff's (spec 116), and it also takes a bar in the cell after the
 * number. A line difftastic changed has no tint at all (spec 120); its
 * number is coloured as difftastic colours it, and it takes no bar.
 */
export function outerChangeFg(line: DiffLine | undefined): string | undefined {
  const change = line?.outerChange ?? structuralChange(line)
  if (change === "addition") return theme.green
  if (change === "deletion") return theme.red
  return undefined
}

export const OUTER_CHANGE_BAR = "▌"

/** The bar is the nested diff's alone. */
export function outerChangeBarFg(line: DiffLine | undefined): string | undefined {
  if (line?.outerChange === "addition") return theme.green
  if (line?.outerChange === "deletion") return theme.red
  return undefined
}

export function outerChangeBar(line: DiffLine | undefined): string {
  return line?.outerChange ? OUTER_CHANGE_BAR : " "
}

function structuralChange(line: DiffLine | undefined): "addition" | "deletion" | undefined {
  if (line?.structuralChange && (line.type === "addition" || line.type === "deletion")) return line.type
  return undefined
}
