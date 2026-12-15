import { describe, expect, test } from "bun:test"
import { parseDiff } from "../utils/diff-parser"
import { DiffLineMapping } from "../vim-diff/line-mapping"
import { EDIT_DIFF, handEdit, pendingEdit } from "../testing/edits"
import type { Edit } from "../features/edits/types"
import { ghostEditsOf } from "./ghost-rows"
import { buildRows, lineKey } from "./rows"
import { diffSigns, EDIT_GLYPH } from "./signs"
import { createComment } from "../types"

const mappingWith = (edits: readonly Edit[], raw = EDIT_DIFF) =>
  new DiffLineMapping(parseDiff(raw), "all", undefined, { ghostEdits: ghostEditsOf(edits) })

const REPLACE = pendingEdit("replace", "src/a.ts", 3, ["const c = 4"], ["const c = 40", "const cc = 41"])

describe("ghostEditsOf", () => {
  test("only pending edits that write lines draw rows", () => {
    const ghosts = ghostEditsOf([
      REPLACE,
      pendingEdit("delete", "src/a.ts", 4, ["const d = 5"], []),
      handEdit("hand", "src/a.ts", 1, ["x"], ["y"]),
    ])
    expect(ghosts.get("src/a.ts")).toEqual([{ id: "replace", below: 3, lines: ["const c = 40", "const cc = 41"] }])
  })
})

describe("ghost rows in the mapping", () => {
  test("go below their line, numbered in order, hanging off it", () => {
    const mapping = mappingWith([REPLACE])
    const lines = mapping.allLines
    const anchor = lines.findIndex((line) => line.newLineNum === 3)
    expect(lines.slice(anchor + 1, anchor + 3).map((line) => [line.type, line.content, line.ghostAnchor])).toEqual([
      ["ghost", "const c = 40", anchor],
      ["ghost", "const cc = 41", anchor],
    ])
    lines.forEach((line, index) => expect(line.visualIndex).toBe(index))
  })

  test("an insertion at the top of the file goes above line 1 and hangs off it", () => {
    const raw = EDIT_DIFF
    const mapping = mappingWith([pendingEdit("top", "src/a.ts", 1, [], ["// header"], { endLine: 0 })], raw)
    const ghost = mapping.allLines.findIndex((line) => line.type === "ghost")
    expect(mapping.getLine(ghost - 1)?.type).toBe("file-header")
    expect(mapping.getLine(ghost + 1)?.newLineNum).toBe(1)
    expect(mapping.getLine(ghost)?.ghostAnchor).toBe(ghost + 1)
  })

  test("an edit whose line is not shown draws nothing", () => {
    const mapping = mappingWith([pendingEdit("far", "src/a.ts", 40, ["x"], ["y"])])
    expect(mapping.allLines.some((line) => line.type === "ghost")).toBe(false)
  })

  test("c, A and a note on a ghost row anchor on the line it hangs off", () => {
    const mapping = mappingWith([REPLACE])
    const ghost = mapping.allLines.findIndex((line) => line.type === "ghost")
    const anchor = mapping.getLine(ghost)!.ghostAnchor!
    expect(mapping.getCommentAnchor(ghost)).toEqual(mapping.getCommentAnchor(anchor))
    expect(mapping.getCommentAnchor(ghost)?.line).toBe(3)
    expect(mapping.hashAt(ghost)).toBe(mapping.hashAt(anchor))
    expect(mapping.isCommentable(ghost)).toBe(false)
  })

  test("each ghost row has a key of its own, in either view", () => {
    const mapping = mappingWith([REPLACE])
    const keys = mapping.allLines.map((_, index) => lineKey(mapping.allLines, index))
    expect(new Set(keys).size).toBe(keys.length)
    const split = buildRows(mapping.allLines, "split").map((row) => row.key)
    expect(new Set(split).size).toBe(split.length)
  })

  test("in split a ghost row is a pair with no old half", () => {
    const mapping = mappingWith([REPLACE])
    const ghost = mapping.allLines.findIndex((line) => line.type === "ghost")
    const row = buildRows(mapping.allLines, "split").find((candidate) => candidate.kind === "pair" && candidate.right === ghost)
    expect(row).toEqual(expect.objectContaining({ kind: "pair", right: ghost }))
    expect(row && "left" in row ? row.left : undefined).toBeUndefined()
  })
})

describe("diffSigns", () => {
  test("an edit's replaced lines and ghost rows carry the edit sign", () => {
    const mapping = mappingWith([REPLACE])
    const signed = [...diffSigns(mapping, [], [REPLACE])].map(([line, sign]) => [mapping.getLine(line)!.content, sign.glyph])
    expect(signed).toEqual([
      ["const c = 4", EDIT_GLYPH],
      ["const c = 40", EDIT_GLYPH],
      ["const cc = 41", EDIT_GLYPH],
    ])
  })

  test("a comment on the same line wins", () => {
    const mapping = mappingWith([REPLACE])
    const line = mapping.findVisualLineForFileLine("src/a.ts", 3)!
    expect(diffSigns(mapping, [createComment("src/a.ts", 3, "hm")], [REPLACE]).get(line)?.glyph).toBe("●")
  })

  test("a hand edit's written lines move past what earlier hunks of its capture added", () => {
    const mapping = mappingWith([])
    const first = handEdit("one", "src/a.ts", 1, [], ["// added"], { endLine: 0, capture: "c" })
    // Line 2 when nvim opened the file; the line added above it makes it line 3.
    const second = handEdit("two", "src/a.ts", 2, ["const c = 3"], ["const c = 4"], { capture: "c" })
    const signed = [...diffSigns(mapping, [], [first, second]).keys()].map((line) => mapping.getLine(line)!.newLineNum)
    expect(signed.sort()).toEqual([1, 3])
  })
})
