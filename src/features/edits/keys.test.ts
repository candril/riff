import { describe, expect, test } from "bun:test"
import { parseDiff } from "../../utils/diff-parser"
import { DiffLineMapping } from "../../vim-diff/line-mapping"
import { ghostEditsOf } from "../../diff-rows/ghost-rows"
import { EDIT_DIFF, pendingEdit } from "../../testing/edits"
import { adjacentEdit, editAt } from "./keys"
import { createEditsState } from "./state"
import type { Edit } from "./types"

const TWO_FILES = EDIT_DIFF + EDIT_DIFF.replaceAll("src/a.ts", "src/b.ts")

const A3 = pendingEdit("a3", "src/a.ts", 3, ["const c = 4"], ["const c = 40"])
const A_INSERT = pendingEdit("a-ins", "src/a.ts", 2, [], ["// note"], { endLine: 1 })
const B4 = pendingEdit("b4", "src/b.ts", 4, ["const d = 5"], [])
const EDITS = [B4, A3, A_INSERT]

const mapping = (edits: readonly Edit[]) =>
  new DiffLineMapping(parseDiff(TWO_FILES), "all", undefined, { ghostEdits: ghostEditsOf(edits) })

describe("editAt", () => {
  test("finds the edit on its replaced line and on its ghost rows, none elsewhere", () => {
    const m = mapping(EDITS)
    const replaced = m.findVisualLineForFileLine("src/a.ts", 3)!
    expect(editAt(m, replaced, EDITS)?.id).toBe("a3")
    expect(editAt(m, replaced + 1, EDITS)?.id).toBe("a3")
    const ghost = m.allLines.findIndex((line) => line.editId === "a-ins")
    expect(editAt(m, ghost, EDITS)?.id).toBe("a-ins")
    expect(editAt(m, m.findVisualLineForFileLine("src/a.ts", 1)!, EDITS)).toBeNull()
  })
})

describe("adjacentEdit", () => {
  test("walks edits by file and place, an insertion after the line it follows", () => {
    const m = mapping(EDITS)
    const order: string[] = []
    let row = 0
    for (let i = 0; i < 3; i++) {
      const next = adjacentEdit(m, row, EDITS, 1)!
      order.push(next.id)
      row = next.id === "a-ins" ? m.allLines.findIndex((line) => line.editId === "a-ins") : m.findVisualLineForFileLine(next.path, next.startLine)!
    }
    expect(order).toEqual(["a-ins", "a3", "b4"])
  })

  test("wraps at both ends", () => {
    const m = mapping(EDITS)
    const last = m.findVisualLineForFileLine("src/b.ts", 4)!
    expect(adjacentEdit(m, last, EDITS, 1)?.id).toBe("a-ins")
    const first = m.findVisualLineForFileLine("src/a.ts", 1)!
    expect(adjacentEdit(m, first, EDITS, -1)?.id).toBe("b4")
  })

  test("none without edits", () => {
    expect(adjacentEdit(mapping([]), 0, [], 1)).toBeNull()
  })
})

describe("drawn", () => {
  test("leaves out a pending edit made against another head", async () => {
    const stale = pendingEdit("old", "src/a.ts", 1, ["const a = 1"], ["const a = 0"], { base: "older" })
    const edits = createEditsState(() => [A3, stale], () => "head1")
    await edits.load()
    expect(edits.drawn().map((edit) => edit.id)).toEqual(["a3"])
    expect(edits.snapshot().drawn.map((edit) => edit.id)).toEqual(["a3"])
  })
})
