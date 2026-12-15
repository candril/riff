import type { DiffLineType } from "../vim-diff/types"

export const ADDITION_BG = "#1e3a2f"
export const DELETION_BG = "#3a1e2f"

// A clear step brighter than the row's own tint, so the cursor line stands out and still says which side it is.
export const CURSOR_ADDITION_BG = "#28503c"
export const CURSOR_DELETION_BG = "#502838"
export const CURSOR_LINE_BG = "#2a2b3d"

// `base` warmed toward peach, the edit sign's colour, so a line not in the file yet reads apart from an added one (spec 122).
export const GHOST_BG = "#33282c"
export const CURSOR_GHOST_BG = "#4a3634"

export function cursorLineBg(type: DiffLineType | undefined): string {
  if (type === "ghost") return CURSOR_GHOST_BG
  if (type === "addition") return CURSOR_ADDITION_BG
  if (type === "deletion") return CURSOR_DELETION_BG
  return CURSOR_LINE_BG
}
