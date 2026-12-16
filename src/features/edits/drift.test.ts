import { describe, expect, test } from "bun:test"
import { hashLines } from "../../utils/line-hash"
import { editFilesToRead, editPlacement } from "./drift"
import { createEditsState } from "./state"
import type { Edit } from "./types"

const pending = (over: Partial<Edit> = {}): Edit => {
  const before = over.before ?? ["b", "c"]
  return {
    id: "e1",
    kind: "pending",
    path: "src/a.ts",
    base: "head",
    startLine: 2,
    endLine: 1 + before.length,
    before,
    after: ["B"],
    beforeHash: hashLines(before),
    capture: "c1",
    created: "2026-12-15T10:00:00.000Z",
    state: { kind: "pending" },
    ...over,
  }
}

describe("editPlacement", () => {
  test("a pending edit whose lines still read at their stored place is here", () => {
    expect(editPlacement(pending(), ["a", "b", "c", "d"])).toEqual({ kind: "here", startLine: 2, endLine: 3 })
  })

  test("a pending edit whose lines moved is placed where they went, keeping where they were", () => {
    expect(editPlacement(pending(), ["x", "y", "a", "b", "c", "d"])).toEqual({
      kind: "moved",
      startLine: 4,
      endLine: 5,
      fromStartLine: 2,
      fromEndLine: 3,
    })
  })

  test("reindenting the lines keeps them found", () => {
    expect(editPlacement(pending(), ["a", "  b", "  c"]).kind).toBe("here")
  })

  test("a pending edit whose lines are gone, or whose file is gone, is lost", () => {
    expect(editPlacement(pending(), ["a", "b", "C", "d"])).toEqual({ kind: "lost" })
    expect(editPlacement(pending(), null)).toEqual({ kind: "lost" })
  })

  test("a file not read yet, or an insertion with no lines to follow, stays unchecked at its stored lines", () => {
    expect(editPlacement(pending(), undefined)).toEqual({ kind: "unchecked", startLine: 2, endLine: 3 })
    const insertion = pending({ before: [], startLine: 4, endLine: 3 })
    expect(editPlacement(insertion, ["a"])).toEqual({ kind: "unchecked", startLine: 4, endLine: 3 })
  })

  test("a hand edit follows the lines it wrote, not the ones it replaced", () => {
    const hand = pending({ kind: "hand", before: ["old"], after: ["n1", "n2"], startLine: 2, endLine: 2 })
    expect(editPlacement(hand, ["a", "n1", "n2"])).toEqual({ kind: "here", startLine: 2, endLine: 3 })
    expect(editPlacement(hand, ["a", "z", "n1", "n2"])).toMatchObject({ kind: "moved", startLine: 3, endLine: 4 })
    expect(editPlacement(hand, ["a", "old"])).toEqual({ kind: "lost" })
  })
})

describe("edits state with the files read", () => {
  test("places each edit off the cache's new side and counts a lost pending edit as failed", async () => {
    const here = pending({ id: "here" })
    const lost = pending({ id: "lost", path: "src/b.ts" })
    const contents = () => ({
      "src/a.ts": { newContent: "a\nb\nc\n", oldContent: null, loading: false },
      "src/b.ts": { newContent: "nothing\n", oldContent: null, loading: false },
    })
    const state = createEditsState(() => [here, lost], () => "head", contents)
    await state.load()
    expect(state.placement(here).kind).toBe("here")
    expect(state.isLost(lost)).toBe(true)
    expect(state.lost().map((e) => e.id)).toEqual(["lost"])
    expect(state.counts()).toEqual({ pending: 1, stale: 0, failed: 1, hand: 0, withOpencode: 0, verified: 0 })
    expect(state.snapshot().placement).toEqual({
      here: { kind: "here", startLine: 2, endLine: 3 },
      lost: { kind: "lost" },
    })
  })

  test("asks for the files of edits with lines to follow, once each", () => {
    const edits = [pending(), pending({ id: "e2" }), pending({ id: "ins", path: "src/c.ts", before: [], startLine: 1, endLine: 0 })]
    expect(editFilesToRead(edits, () => false)).toEqual(["src/a.ts"])
    expect(editFilesToRead(edits, () => true)).toEqual([])
  })
})
