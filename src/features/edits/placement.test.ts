import { describe, expect, test } from "bun:test"
import { DOES_NOT_APPLY, placeEdits } from "./placement"
import type { Edit } from "./types"
import { hashLines } from "../../utils/line-hash"

const HEAD = "head-sha"

function edit(id: string, startLine: number, before: string[], after: string[], base = HEAD): Edit {
  return {
    id,
    kind: "pending",
    path: "src/a.ts",
    base,
    startLine,
    endLine: startLine + before.length - 1,
    before,
    after,
    beforeHash: hashLines(before),
    capture: "c",
    created: "2026-12-15T10:00:00Z",
    state: { kind: "pending" },
  }
}

const FILE = "one\ntwo\nthree\nfour\n"

describe("placing an edit", () => {
  test("on its own head it goes at its stored line", () => {
    const result = placeEdits(FILE, [edit("a", 2, ["two"], ["TWO"])], HEAD)
    expect(result.text).toBe("one\nTWO\nthree\nfour\n")
    expect(result.placed.map((p) => [p.edit.id, p.at, p.moved])).toEqual([["a", 2, false]])
    expect(result.unplaced).toEqual([])
  })

  test("on its own head, lines that do not read as stored do not apply, even if found elsewhere", () => {
    const result = placeEdits("zero\none\ntwo\n", [edit("a", 1, ["two"], ["TWO"])], HEAD)
    expect(result.unplaced.map((u) => [u.edit.id, u.reason])).toEqual([["a", DOES_NOT_APPLY]])
    expect(result.text).toBe("zero\none\ntwo\n")
  })

  test("on another head it is found wherever its lines are, once, and counts as moved", () => {
    const result = placeEdits("zero\n" + FILE, [edit("a", 2, ["two", "three"], ["2", "3"], "old")], HEAD)
    expect(result.placed.map((p) => [p.at, p.moved])).toEqual([[3, true]])
    expect(result.text).toBe("zero\none\n2\n3\nfour\n")
  })

  test("on another head, lines not found, or found twice, do not apply", () => {
    const result = placeEdits("x\ny\nx\n", [edit("gone", 1, ["nope"], []), edit("twice", 1, ["x"], ["X"], "old")], HEAD)
    expect(result.placed).toEqual([])
    expect(result.unplaced.map((u) => u.edit.id)).toEqual(["gone", "twice"])
  })

  test("an insertion goes below its line on its head and is never placed on another", () => {
    const insertion = { ...edit("i", 3, [], ["new"]), endLine: 2 }
    expect(placeEdits(FILE, [insertion], HEAD).text).toBe("one\ntwo\nnew\nthree\nfour\n")
    expect(placeEdits(FILE, [{ ...insertion, base: "old" }], HEAD).unplaced).toHaveLength(1)
  })

  test("several edits in a file all land, a deletion takes its lines, and a clash leaves the second out", () => {
    const result = placeEdits(FILE, [edit("a", 1, ["one"], ["ONE"]), edit("d", 3, ["three"], []), edit("clash", 1, ["one", "two"], ["x"])], HEAD)
    expect(result.text).toBe("ONE\ntwo\nfour\n")
    expect(result.unplaced.map((u) => u.edit.id)).toEqual(["clash"])
  })

  test("a file without a final newline stays without one; a missing file takes an insertion at its top", () => {
    expect(placeEdits("one\ntwo", [edit("a", 2, ["two"], ["TWO"])], HEAD).text).toBe("one\nTWO")
    expect(placeEdits(null, [{ ...edit("i", 1, [], ["hello"]), endLine: 0 }], HEAD).text).toBe("hello\n")
  })
})
