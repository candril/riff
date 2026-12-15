/**
 * The edit keys in the diff (spec 122): `]e` / `[e` walk the edits the diff
 * draws across files, wrapping as `]r` / `[r` do, and `X` drops the edit at
 * the cursor after a confirm.
 */

import type { ConfirmState } from "../confirm/state"
import type { ToastState } from "../toast/state"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import { revealAnchor, type ThreadMotionContext } from "../thread-motion"
import type { EditsState } from "./state"
import type { Edit } from "./types"
import { markedLines, type MarkedLines } from "./marked-lines"

/** The edit a row of the diff belongs to: a ghost row's own, or the edit marking the line. */
export function editAt(mapping: DiffLineMapping, row: number, edits: readonly Edit[]): Edit | null {
  const line = mapping.getLine(row)
  if (!line?.filename) return null
  if (line.type === "ghost") return edits.find((edit) => edit.id === line.editId) ?? null
  if (line.type !== "context" && line.type !== "addition") return null
  const at = line.newLineNum
  if (at === undefined) return null
  const marked = markedLines(edits)
  return (
    edits.find((edit) => {
      const span = marked.get(edit.id)!
      return edit.path === line.filename && at >= span.first && at < span.first + span.count
    }) ?? null
  )
}

/**
 * Where an edit sits for ordering and landing: its first marked line, or for
 * an insertion the line it goes below, half a line on so it sorts after it.
 */
function placeOf(edit: Edit, marked: MarkedLines): number {
  const span = marked.get(edit.id)!
  return span.count > 0 ? span.first : edit.endLine + 0.5
}

/** Where the cursor stands among the edits: its row's file line, a ghost row at its edit's place. */
function cursorPlace(
  mapping: DiffLineMapping,
  row: number,
  edits: readonly Edit[],
  marked: MarkedLines
): { path: string; place: number } | null {
  const line = mapping.getLine(row)
  if (!line?.filename) return null
  if (line.type === "ghost") {
    const edit = edits.find((candidate) => candidate.id === line.editId)
    return edit ? { path: edit.path, place: placeOf(edit, marked) } : null
  }
  const at = line.newLineNum ?? line.oldLineNum
  return at === undefined ? null : { path: line.filename, place: at }
}

/** The next (1) or previous (-1) edit from the cursor, across files, wrapping at either end. */
export function adjacentEdit(
  mapping: DiffLineMapping,
  row: number,
  edits: readonly Edit[],
  dir: 1 | -1
): Edit | null {
  if (edits.length === 0) return null
  const marked = markedLines(edits)
  const ordered = [...edits].sort(
    (a, b) => a.path.localeCompare(b.path) || placeOf(a, marked) - placeOf(b, marked)
  )
  const from = cursorPlace(mapping, row, edits, marked)
  if (!from) return dir === 1 ? ordered[0]! : ordered[ordered.length - 1]!
  const compare = (edit: Edit) => edit.path.localeCompare(from.path) || placeOf(edit, marked) - from.place
  if (dir === 1) return ordered.find((edit) => compare(edit) > 0) ?? ordered[0]!
  return ordered.findLast((edit) => compare(edit) < 0) ?? ordered[ordered.length - 1]!
}

export interface EditKeysContext {
  getVimState: () => VimCursorState
  setVimState: (state: VimCursorState) => void
  getLineMapping: () => DiffLineMapping
  rebuildLineMapping: () => void
  ensureCursorVisible: () => void
  render: () => void
  confirm: Pick<ConfirmState, "show" | "close">
  toast: Pick<ToastState, "show">
  edits: Pick<EditsState, "drawn" | "drop">
  /** Deletes the edit from the review's store. */
  deleteEdit: (id: string) => Promise<void>
  /** How `]e` / `[e` bring a line in another file into view, as `]r` does. */
  threadMotionContext: ThreadMotionContext
}

/** `]e` / `[e`: the cursor on the next or previous edit, an insertion's first ghost row. */
export function stepToEdit(dir: 1 | -1, ctx: EditKeysContext): boolean {
  const edits = ctx.edits.drawn()
  const target = adjacentEdit(ctx.getLineMapping(), ctx.getVimState().line, edits, dir)
  if (!target) {
    ctx.toast.show("No edits", "info")
    ctx.render()
    return true
  }
  const span = markedLines(edits).get(target.id)!
  const line = span.count > 0 ? span.first : Math.max(1, target.endLine)
  revealAnchor({ filename: target.path, line, side: "RIGHT" }, ctx.threadMotionContext)
  if (span.count === 0) {
    const ghost = ctx.getLineMapping().allLines.findIndex((row) => row.type === "ghost" && row.editId === target.id)
    if (ghost >= 0) ctx.setVimState({ ...ctx.getVimState(), line: ghost })
  }
  ctx.ensureCursorVisible()
  ctx.render()
  return true
}

function describe(edit: Edit): string {
  const lines = edit.endLine >= edit.startLine ? `${edit.startLine}–${edit.endLine}` : `below ${edit.endLine}`
  return `${edit.path}:${lines.replace(/^(\d+)–\1$/, "$1")}`
}

/**
 * `X`: drop the edit at the cursor, once confirmed. A pending edit is gone
 * with its ghost rows; a hand edit loses only its mark, its lines stay in
 * the file. False on a row no edit touches, so the key goes no further.
 */
export function dropEditAtCursor(ctx: EditKeysContext): boolean {
  const edit = editAt(ctx.getLineMapping(), ctx.getVimState().line, ctx.edits.drawn())
  if (!edit) return false
  const hand = edit.kind === "hand"
  ctx.confirm.show({
    title: hand ? "Forget Edit Mark" : "Drop Edit",
    message: hand
      ? "Forget this edit's mark? The lines stay in the file."
      : "Drop this pending edit? It will not be applied.",
    details: describe(edit),
    onConfirm: () => {
      ctx.confirm.close()
      void ctx.deleteEdit(edit.id).then(
        () => {
          ctx.edits.drop([edit.id])
          const row = ctx.getVimState().line
          const before = ctx.getLineMapping()
          const own = before.ownLineOf(row)
          const stood = own === null ? undefined : before.getLine(own)
          ctx.rebuildLineMapping()
          // Ghost rows go with the edit, moving every row below them: the cursor
          // stays on its file line, a ghost row's on the line it hung off.
          const after = ctx.getLineMapping()
          const found =
            stood?.filename && stood.newLineNum !== undefined
              ? after.findVisualLineForFileLine(stood.filename, stood.newLineNum)
              : null
          ctx.setVimState({ ...ctx.getVimState(), line: found ?? Math.min(row, Math.max(0, after.lineCount - 1)) })
          ctx.toast.show(hand ? "Edit mark forgotten" : "Edit dropped", "success")
          ctx.ensureCursorVisible()
          ctx.render()
        },
        (error: unknown) => {
          ctx.toast.show(`Could not drop the edit: ${error instanceof Error ? error.message : String(error)}`, "error")
          ctx.render()
        }
      )
      ctx.render()
    },
    onCancel: () => {
      ctx.confirm.close()
      ctx.render()
    },
  })
  ctx.render()
  return true
}
