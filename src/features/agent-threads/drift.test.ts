import { test, expect, describe } from "bun:test"
import { anchorDrift } from "./drift"
import { hashLine } from "../../utils/line-hash"
import { DRIFT_WINDOW } from "../../utils/line-drift"
import type { AgentThreadAnchor } from "./types"

const anchor = (over: Partial<AgentThreadAnchor> = {}): AgentThreadAnchor => ({
  filename: "src/a.ts",
  line: 3,
  side: "RIGHT",
  anchorHash: hashLine("three"),
  ...over,
})

const lines = ["one", "two", "three", "four", "five"]

describe("anchorDrift", () => {
  test("a line still where it was is here", () => {
    expect(anchorDrift(anchor(), lines)).toEqual({ kind: "here" })
  })

  test("lines inserted above move it down", () => {
    expect(anchorDrift(anchor(), ["a", "b", ...lines])).toEqual({ kind: "moved", line: 5 })
  })

  test("lines removed above move it up", () => {
    expect(anchorDrift(anchor(), ["two", "three", "four"])).toEqual({ kind: "moved", line: 2 })
  })

  test("of two matches the nearer wins", () => {
    const repeated = ["three", "x", "y", "z", "q", "three"]
    expect(anchorDrift(anchor({ line: 4 }), repeated)).toEqual({ kind: "moved", line: 6 })
    expect(anchorDrift(anchor({ line: 3 }), repeated)).toEqual({ kind: "moved", line: 1 })
  })

  test("a match beyond the window is lost", () => {
    const far = [...Array.from({ length: DRIFT_WINDOW + 3 }, (_, i) => `filler ${i}`), "three"]
    expect(anchorDrift(anchor(), far)).toEqual({ kind: "lost" })
  })

  test("a match at the window's edge is still found", () => {
    const edge = [...Array.from({ length: DRIFT_WINDOW + 2 }, (_, i) => `filler ${i}`), "three"]
    expect(anchorDrift(anchor(), edge)).toEqual({ kind: "moved", line: 3 + DRIFT_WINDOW })
  })

  test("a line that is gone is lost", () => {
    expect(anchorDrift(anchor(), ["one", "two", "four"])).toEqual({ kind: "lost" })
  })

  test("a file gone on the anchor's side is lost", () => {
    expect(anchorDrift(anchor(), null)).toEqual({ kind: "lost" })
  })

  test("a range moves as a block, its start keeping its distance", () => {
    const ranged = anchor({ startLine: 1, line: 3 })
    expect(anchorDrift(ranged, ["new", "new", ...lines])).toEqual({ kind: "moved", line: 5, startLine: 3 })
    expect(anchorDrift(ranged, lines)).toEqual({ kind: "here" })
  })

  test("a range pushed above the file's top starts at line 1", () => {
    expect(anchorDrift(anchor({ startLine: 1, line: 3 }), ["three"])).toEqual({
      kind: "moved",
      line: 1,
      startLine: 1,
    })
  })

  test("an anchor with no hash is not judged", () => {
    expect(anchorDrift(anchor({ anchorHash: undefined }), lines)).toEqual({ kind: "unchecked" })
    expect(anchorDrift(anchor({ anchorHash: undefined }), null)).toEqual({ kind: "unchecked" })
  })

  test("a LEFT anchor is looked for in the lines it is given, the base's", () => {
    const base = ["zero", ...lines]
    expect(anchorDrift(anchor({ side: "LEFT" }), base)).toEqual({ kind: "moved", line: 4 })
  })

  test("reindenting does not move it", () => {
    expect(anchorDrift(anchor(), ["one", "two", "    three"])).toEqual({ kind: "here" })
  })
})
