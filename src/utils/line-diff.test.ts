import { describe, expect, test } from "bun:test"
import { diffLines, splitLines } from "./line-diff"

/** Applies hunks (in `a`'s numbering) to `a`, bottom first, to prove they turn it into `b`. */
function apply(a: string[], hunks: ReturnType<typeof diffLines>): string[] {
  const out = [...a]
  for (const hunk of [...hunks].reverse()) out.splice(hunk.startLine - 1, hunk.before.length, ...hunk.after)
  return out
}

describe("diffLines", () => {
  test("no change is no hunks", () => {
    expect(diffLines(["a", "b"], ["a", "b"])).toEqual([])
    expect(diffLines([], [])).toEqual([])
  })

  test("a changed line is one hunk replacing it", () => {
    expect(diffLines(["a", "if (a > b) {", "c"], ["a", "if (a >= b) {", "c"])).toEqual([
      { startLine: 2, endLine: 2, before: ["if (a > b) {"], after: ["if (a >= b) {"] },
    ])
  })

  test("an insertion replaces nothing and sits below the line it follows", () => {
    expect(diffLines(["a", "b"], ["a", "x", "y", "b"])).toEqual([{ startLine: 2, endLine: 1, before: [], after: ["x", "y"] }])
    expect(diffLines(["a"], ["top", "a"])).toEqual([{ startLine: 1, endLine: 0, before: [], after: ["top"] }])
    expect(diffLines([], ["new"])).toEqual([{ startLine: 1, endLine: 0, before: [], after: ["new"] }])
  })

  test("a deletion writes nothing", () => {
    expect(diffLines(["a", "b", "c", "d"], ["a", "d"])).toEqual([{ startLine: 2, endLine: 3, before: ["b", "c"], after: [] }])
  })

  test("edits apart are separate hunks, numbered in the baseline", () => {
    const a = ["1", "2", "3", "4", "5", "6"]
    const b = ["1", "two", "3", "4", "5", "6", "7"]
    expect(diffLines(a, b)).toEqual([
      { startLine: 2, endLine: 2, before: ["2"], after: ["two"] },
      { startLine: 7, endLine: 6, before: [], after: ["7"] },
    ])
  })

  test("repeated lines still give hunks that rebuild the new file", () => {
    const a = ["}", "x", "}", "}", "y", "}", "z"]
    const b = ["}", "}", "y", "q", "}", "}", "z", "}"]
    expect(apply(a, diffLines(a, b))).toEqual(b)
  })

  test("random edits always rebuild the new file", () => {
    let seed = 7
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed % n
    }
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: rand(12) }, () => String(rand(4)))
      const b = Array.from({ length: rand(12) }, () => String(rand(4)))
      expect(apply(a, diffLines(a, b))).toEqual(b)
    }
  })
})

describe("splitLines", () => {
  test("a final newline ends the last line", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"])
    expect(splitLines("a\nb")).toEqual(["a", "b"])
    expect(splitLines("")).toEqual([])
    expect(splitLines("\n")).toEqual([""])
  })
})
