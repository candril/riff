import { TextAttributes } from "@opentui/core"
import { colors, theme } from "../theme"
import type { DiffLine } from "../vim-diff/types"
import { outerChangeFg } from "./outer-change"

/**
 * The cursor line's number is lavender and bold, as catppuccin's
 * CursorLineNr draws it in nvim: on a run of red or green rows the brighter
 * tint alone hardly tells the cursor apart. A number that already says which
 * side changed keeps its colour and only turns bold.
 */
export function lineNumberStyle(
  line: DiffLine | undefined,
  inThread: boolean,
  atCursor: boolean
): { fg: string; attributes: number } {
  const change = outerChangeFg(line)
  const attributes = atCursor ? TextAttributes.BOLD : 0
  if (change) return { fg: change, attributes }
  if (atCursor) return { fg: theme.lavender, attributes }
  return { fg: inThread ? colors.threadLineNumber : theme.overlay0, attributes }
}
