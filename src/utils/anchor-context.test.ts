import { describe, expect, test } from "bun:test"
import { anchorContextOf, contextRegion, formatAnchorContext, parseAnchorContext } from "./anchor-context"
import { hashLine } from "./line-hash"

const file = ["a", "b", "c", "d", "e", "f", "g", "h"]

describe("anchorContextOf", () => {
  test("keeps three lines on each side, fewer at the file's edges", () => {
    expect(anchorContextOf(file, 4, 5)).toEqual({ above: ["a", "b", "c"].map(hashLine), below: ["f", "g", "h"].map(hashLine) })
    expect(anchorContextOf(file, 1, 1)).toEqual({ above: [], below: ["b", "c", "d"].map(hashLine) })
    expect(anchorContextOf(file, 7, 8)).toEqual({ above: ["d", "e", "f"].map(hashLine), below: [] })
  })
})

describe("formatAnchorContext and parseAnchorContext", () => {
  test("round-trip, an empty side included", () => {
    for (const context of [anchorContextOf(file, 4, 5), anchorContextOf(file, 1, 1), anchorContextOf(["x"], 1, 1)]) {
      expect(parseAnchorContext(formatAnchorContext(context))).toEqual(context)
    }
  })

  test("anything else reads as no context", () => {
    expect(parseAnchorContext(undefined)).toBeUndefined()
    expect(parseAnchorContext("abc")).toBeUndefined()
    expect(parseAnchorContext("zz|")).toBeUndefined()
    expect(parseAnchorContext("a,b,c,d|")).toBeUndefined()
  })
})

describe("contextRegion", () => {
  const context = anchorContextOf(file, 4, 5)

  test("the lines between the context, however many replaced the range", () => {
    expect(contextRegion(context, 4, 5, file)).toEqual({ startLine: 4, endLine: 5 })
    expect(contextRegion(context, 4, 5, ["a", "b", "c", "X", "f", "g", "h"])).toEqual({ startLine: 4, endLine: 4 })
    expect(contextRegion(context, 4, 5, ["a", "b", "c", "f", "g", "h"])).toEqual({ startLine: 4, endLine: 3 })
  })

  test("null where a side's context is gone", () => {
    expect(contextRegion(context, 4, 5, ["a", "b", "c", "X"].concat(["p", "q", "r"]))).toBeNull()
  })
})
