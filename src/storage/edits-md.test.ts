import { describe, expect, test } from "bun:test"
import type { Edit } from "../features/edits/types"
import { parseEdit, serializeEdit } from "./edits-md"

const edit: Edit = {
  id: "7f3c",
  kind: "pending",
  path: "src/foo.ts",
  base: "52b0fd1e",
  startLine: 41,
  endLine: 41,
  before: ["  if (a > b) {"],
  after: ["  if (a >= b) {"],
  beforeHash: "9a1e",
  capture: "2c81",
  created: "2026-12-15T10:24:43.000Z",
  state: { kind: "pending" },
}

describe("edit files", () => {
  test("read as the spec's frontmatter and diff block", () => {
    expect(serializeEdit(edit)).toBe(
      [
        "---",
        "id: 7f3c",
        "kind: pending",
        "path: src/foo.ts",
        "base: 52b0fd1e",
        "startLine: 41",
        "endLine: 41",
        "beforeHash: 9a1e",
        "capture: 2c81",
        "created: 2026-12-15T10:24:43.000Z",
        "state: pending",
        "---",
        "",
        "```diff",
        "-  if (a > b) {",
        "+  if (a >= b) {",
        "```",
        "",
      ].join("\n")
    )
  })

  test("round-trip: a failed hand edit, an insertion, a deletion, and a hunk with fences and blank lines", () => {
    const cases: Edit[] = [
      edit,
      { ...edit, kind: "hand", base: "xlyulqsz", state: { kind: "failed", reason: "lines not found: moved?" } },
      { ...edit, startLine: 42, endLine: 41, before: [], after: ["", "x"] },
      { ...edit, startLine: 1, endLine: 2, before: ["", "-- a"], after: [] },
      { ...edit, before: ["```ts"], after: ["````", "+ plus"] },
    ]
    for (const c of cases) expect(parseEdit(serializeEdit(c))).toEqual(c)
  })

  test("round-trip: the thread an edit is with opencode in, and a hand edit it verified", () => {
    const handed: Edit = { ...edit, opencode: { thread: "3f9c2a1e" } }
    expect(serializeEdit(handed)).toContain("\nopencode: 3f9c2a1e\n")
    expect(parseEdit(serializeEdit(handed))).toEqual(handed)
    const verified: Edit = { ...edit, kind: "hand", opencode: { thread: "3f9c2a1e", verified: true } }
    expect(serializeEdit(verified)).toContain("\nverified: true\n")
    expect(parseEdit(serializeEdit(verified))).toEqual(verified)
    expect(parseEdit(serializeEdit(edit))).not.toHaveProperty("opencode")
  })

  test("a file that is not an edit reads as null", () => {
    const text = serializeEdit(edit)
    expect(parseEdit("no frontmatter")).toBeNull()
    expect(parseEdit(text.replace("kind: pending", "kind: other"))).toBeNull()
    expect(parseEdit(text.replace("startLine: 41", "startLine: 0"))).toBeNull()
    // The replaced range and the `-` lines must agree.
    expect(parseEdit(text.replace("endLine: 41", "endLine: 43"))).toBeNull()
    expect(parseEdit(text.replace("+  if", " context"))).toBeNull()
    expect(parseEdit(text.replace("```diff", "```"))).toBeNull()
  })
})
