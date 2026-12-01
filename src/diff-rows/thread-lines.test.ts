import { describe, expect, test } from "bun:test"
import { code, mappingOf } from "./fixtures"
import { threadLines, type ThreadAnchor } from "./thread-lines"

describe("threadLines", () => {
  const mapping = mappingOf({}, [code])
  const lineOf = (type: string, lineNum: number) =>
    mapping.allLines.findIndex(
      (line) => line.type === type && (type === "deletion" ? line.oldLineNum : line.newLineNum) === lineNum
    )
  const anchor = (line: number, side: ThreadAnchor["side"], startLine?: number): ThreadAnchor => ({
    filename: code.filename,
    line,
    side,
    ...(startLine === undefined ? {} : { startLine }),
  })

  test("no thread lights nothing", () => {
    expect(threadLines(mapping, null).size).toBe(0)
  })

  test("a single-line comment lights its line, in the half of its own side", () => {
    expect([...threadLines(mapping, anchor(2, "RIGHT"))]).toEqual([[lineOf("addition", 2), "right"]])
    expect([...threadLines(mapping, anchor(2, "LEFT"))]).toEqual([[lineOf("deletion", 2), "left"]])
  })

  test("a range lights every line of it on its side, and passes over the removal between", () => {
    expect([...threadLines(mapping, anchor(3, "RIGHT", 1))]).toEqual([
      [lineOf("context", 1), "right"],
      [lineOf("addition", 2), "right"],
      [lineOf("context", 3), "right"],
    ])
  })

  test("a thread on another file or a line the diff does not show lights nothing", () => {
    expect(threadLines(mapping, { ...anchor(1, "RIGHT"), filename: "other.ts" }).size).toBe(0)
    expect(threadLines(mapping, anchor(40, "RIGHT")).size).toBe(0)
  })
})
