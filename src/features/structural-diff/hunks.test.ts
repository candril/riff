import { describe, expect, test } from "bun:test"
import { DiffLineMapping } from "../../vim-diff/line-mapping"
import { computeWordDiff } from "../../vim-diff/word-diff"
import { parseDiff } from "../../utils/diff-parser"
import { readDifft, structuralFile } from "./hunks"
import { tintType } from "../../diff-rows/shown-type"
import { outerChangeBar, outerChangeFg } from "../../split-view/outer-change"
import { theme } from "../../theme"

const OLD = `function load(id: string) {
  const reply = api.get(id)
  if (reply.ok) {
    return reply.data
  }
  return null
}
`

const NEW = `function load(id: string, retries = 3) {
  try {
    const reply = api.get(id)
    if (reply.ok) {
      return reply.data
    }
  } catch (e) {
    log(e)
  }
  return undefined
}
`

// Recorded from `DFT_UNSTABLE=yes difft --display json` 0.69.0, trimmed to the shape riff reads.
const DIFFT = {
  language: "TypeScript",
  status: "changed",
  path: "load.ts",
  aligned_lines: [
    [0, 0], [null, 1], [1, 2], [2, 3], [3, 4], [4, 5], [null, 6], [null, 7], [null, 8], [5, 9], [6, 10], [7, 11],
  ],
  chunks: [
    [
      { rhs: { line_number: 1, changes: [{ start: 2, end: 5 }, { start: 6, end: 7 }] } },
      {
        lhs: { line_number: 0, changes: [] },
        rhs: { line_number: 0, changes: [{ start: 24, end: 25 }, { start: 26, end: 33 }, { start: 34, end: 35 }, { start: 36, end: 37 }] },
      },
    ],
    [
      { rhs: { line_number: 6, changes: [{ start: 2, end: 3 }, { start: 4, end: 9 }, { start: 10, end: 11 }, { start: 11, end: 12 }, { start: 12, end: 13 }, { start: 14, end: 15 }] } },
      { rhs: { line_number: 7, changes: [{ start: 4, end: 7 }, { start: 7, end: 8 }, { start: 8, end: 9 }, { start: 9, end: 10 }] } },
      { rhs: { line_number: 8, changes: [{ start: 2, end: 3 }] } },
      { lhs: { line_number: 5, changes: [{ start: 9, end: 13 }] }, rhs: { line_number: 9, changes: [{ start: 9, end: 18 }] } },
    ],
  ],
}

const GIT = `diff --git a/load.ts b/load.ts
--- a/load.ts
+++ b/load.ts
@@ -1,7 +1,11 @@
-function load(id: string) {
-  const reply = api.get(id)
-  if (reply.ok) {
-    return reply.data
+function load(id: string, retries = 3) {
+  try {
+    const reply = api.get(id)
+    if (reply.ok) {
+      return reply.data
+    }
+  } catch (e) {
+    log(e)
   }
-  return null
+  return undefined
 }
`

const structural = () => structuralFile(OLD, NEW, readDifft(DIFFT)!)!

describe("readDifft", () => {
  test("declines the textual fallback, a one-sided file and anything not in its shape", () => {
    expect(readDifft({ ...DIFFT, language: "Text" })).toBeNull()
    expect(readDifft({ ...DIFFT, language: "Text (6 C# parse errors, exceeded DFT_PARSE_ERROR_LIMIT)" })).toBeNull()
    expect(readDifft({ language: "TypeScript", status: "created", path: "a.ts" })).toBeNull()
    expect(readDifft("nope")).toBeNull()
  })
})

describe("structuralFile", () => {
  test("a reindented line is context, showing the new indentation", () => {
    const lines = structural().diff.split("\n")
    expect(lines).toContain("     const reply = api.get(id)")
    expect(lines.filter((line) => line.startsWith("-"))).toEqual(["-function load(id: string) {", "-  return null"])
  })

  test("a changed pair is a deletion and its addition, side by side", () => {
    const lines = structural().diff.split("\n")
    const at = lines.indexOf("-  return null")
    expect(lines[at + 1]).toBe("+  return undefined")
  })

  test("tokens a space apart are one span", () => {
    expect(structural().newSpans.get(1)).toEqual([{ startCol: 24, endCol: 37 }])
  })

  // Recorded from difftastic 0.69.0: a word changed inside a template literal, which is one token to it.
  const TEMPLATE_OLD = "q(\n  graphql`\n    street\n    street countryId\n  `,\n)\n"
  const TEMPLATE_NEW = "q(\n  graphql`\n    street\n    street country\n  `,\n)\n"
  const whole = (line: number, text: string) => ({ line_number: line, changes: [{ start: 0, end: Buffer.byteLength(text) }] })
  const TEMPLATE = readDifft({
    language: "TypeScript TSX",
    status: "changed",
    aligned_lines: [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4], [5, 5]],
    chunks: [
      [
        { lhs: whole(1, "  graphql`"), rhs: whole(1, "  graphql`") },
        { lhs: whole(2, "    street"), rhs: whole(2, "    street") },
        { lhs: whole(3, "    street countryId"), rhs: whole(3, "    street country") },
        { lhs: whole(4, "  `,"), rhs: whole(4, "  `,") },
      ],
    ],
  })!

  test("a line that says what it said before is unchanged, whatever difftastic marked on it", () => {
    const lines = structuralFile(TEMPLATE_OLD, TEMPLATE_NEW, TEMPLATE)!.diff.split("\n")
    expect(lines.filter((line) => line.startsWith("-") || line.startsWith("+"))).toEqual(["-    street countryId", "+    street country"])
  })

  test("a line difftastic marked whole is narrowed to the words that changed", () => {
    const file = structuralFile(TEMPLATE_OLD, TEMPLATE_NEW, TEMPLATE)!
    expect(file.oldSpans.get(4)).toEqual([{ startCol: 11, endCol: 20 }])
    expect(file.newSpans.get(4)).toEqual([{ startCol: 11, endCol: 18 }])
  })

  test("byte offsets land on characters", () => {
    const old = `const s = "héllo"\n`
    const neu = `const s = "héllo wörld"\n`
    const out = readDifft({
      language: "TypeScript",
      status: "changed",
      aligned_lines: [[0, 0]],
      chunks: [[{ lhs: { line_number: 0, changes: [{ start: 10, end: 18 }] }, rhs: { line_number: 0, changes: [{ start: 10, end: 25 }] } }]],
    })!
    expect(structuralFile(old, neu, out)!.newSpans.get(1)).toEqual([{ startCol: 10, endCol: 23 }])
  })
})

describe("the mapping", () => {
  const mapping = () =>
    new DiffLineMapping(parseDiff(GIT), "all", undefined, { structuralFiles: new Map([["load.ts", structural()]]) })

  test("rows keep their file's line numbers on both sides", () => {
    const reply = mapping().allLines.find((line) => line.content === "    const reply = api.get(id)")!
    expect(reply).toMatchObject({ type: "context", oldLineNum: 2, newLineNum: 3, structural: true })
  })

  test("every row inside git's hunk anchors to GitHub", () => {
    const m = mapping()
    const rows = m.allLines.filter((line) => line.structural)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter((line) => line.expanded)).toEqual([])
    const added = m.allLines.findIndex((line) => line.content === "  } catch (e) {")
    expect(m.getCommentAnchor(added)).toMatchObject({ line: 7, side: "RIGHT", note: false })
  })

  test("a row outside git's hunks is a note", () => {
    const narrow = GIT.replace("@@ -1,7 +1,11 @@", "@@ -1,7 +1,10 @@").replace(/\n \}\n$/, "\n")
    const m = new DiffLineMapping(parseDiff(narrow), "all", undefined, { structuralFiles: new Map([["load.ts", structural()]]) })
    const last = m.allLines.findIndex((line) => line.newLineNum === 11)
    expect(m.getCommentAnchor(last)?.note).toBe(true)
  })

  test("every changed line is untinted and says its side by its number, paired or not, with no bar", () => {
    const lines = mapping().allLines
    const before = lines.find((line) => line.content === "  return null")!
    const after = lines.find((line) => line.content === "  return undefined")!
    const tryLine = lines.find((line) => line.content === "  try {")!
    expect([tintType(before), tintType(after), tintType(tryLine)]).toEqual(["context", "context", "context"])
    expect([outerChangeFg(before), outerChangeFg(after), outerChangeFg(tryLine)]).toEqual([theme.red, theme.green, theme.green])
    expect([before, after, tryLine].map(outerChangeBar)).toEqual([" ", " ", " "])
  })

  test("the painted spans are difftastic's", () => {
    const m = mapping()
    const spans = computeWordDiff(m)
    const signature = m.allLines.findIndex((line) => line.content === "function load(id: string, retries = 3) {")
    expect(spans.get(signature)).toEqual([{ startCol: 24, endCol: 37 }])
    const tryRow = m.allLines.findIndex((line) => line.content === "  try {")
    expect(spans.get(tryRow)).toEqual([{ startCol: 2, endCol: 7 }])
  })
})
