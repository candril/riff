import { expect, test } from "bun:test"
import { commentScope } from "../diff-rows/comment-scope"
import { diffFile } from "../diff-rows/fixtures"
import { createInitialState, type AppState } from "../state"
import { createCursorState } from "../vim-diff/cursor-state"
import { DiffLineMapping } from "../vim-diff/line-mapping"
import type { VimCursorState } from "../vim-diff/types"
import { createCommentsOverlayOpen } from "./comments-overlay-open"

// Lines 3-9 are not in the diff: a `7 lines` fold row between the hunks, and `rest of the file` after them.
const file = diffFile("s.ts", ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -10,2 +10,2 @@", " j", "-k", "+K"])

function setup() {
  const mapping = new DiffLineMapping([file], "all")
  let state: AppState = createInitialState([file], [], "local", "", null, null, [], "local")
  let vim: VimCursorState = createCursorState()
  const toasts: string[] = []
  const overlay = createCommentsOverlayOpen({
    getState: () => state,
    setState: (update: (s: AppState) => AppState) => void (state = update(state)),
    getVimState: () => vim,
    setVimState: (next: VimCursorState) => void (vim = next),
    getLineMapping: () => mapping,
    getCommentScope: () => commentScope(vim, null),
    render: () => {},
    commentDrafts: { on: () => undefined },
    composerPickers: { clear: () => {} },
    codePeek: { close: () => {} },
    toast: { show: (message: string) => void toasts.push(message), current: () => null, clear: () => {} },
  } as never)
  const fold = (content: string) => mapping.allLines.findIndex((l) => l.type === "divider" && l.content === content)
  const at = (row: number, mode: "view" | "compose") => {
    vim = { ...vim, line: row }
    return overlay.openCommentsOverlay(mode)
  }
  return { at, fold, toasts, state: () => state }
}

test("c on a fold row composes on the first line below the fold, as A does", () => {
  const s = setup()
  expect(s.at(s.fold("7 lines"), "compose")).toBe(true)
  expect(s.state().inlineCommentOverlay).toEqual(expect.objectContaining({ open: true, filename: "s.ts", line: 10, side: "RIGHT", mode: "compose" }))
  expect(s.toasts).toEqual([])
})

test("c on a fold with no line of its file below says why instead of doing nothing", () => {
  const s = setup()
  expect(s.at(s.fold("rest of the file"), "compose")).toBe(true)
  expect(s.state().inlineCommentOverlay.open).toBe(false)
  expect(s.toasts).toEqual(["No line here for a comment: move onto one"])
})

test("Enter on a fold is left to the fold, which expands", () => {
  const s = setup()
  expect(s.at(s.fold("7 lines"), "view")).toBe(false)
  expect(s.toasts).toEqual([])
})
