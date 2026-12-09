import { test, expect, describe } from "bun:test"
import { anchoredLines, commentHunk } from "./hunk"
import type { Comment } from "../../types"

function comment(overrides: Partial<Comment> & { id: string }): Comment {
  return {
    filename: "src/app.ts",
    line: 42,
    side: "RIGHT",
    body: "why?",
    createdAt: "2026-01-01T00:00:00Z",
    status: "synced",
    ...overrides,
  }
}

const hunk = "@@ -40,4 +40,4 @@\n context\n-  const old = 1\n+  const now = 2"

describe("the code a comment was written against", () => {
  test("comes from the comment's own stored hunk", () => {
    const comments = [comment({ id: "a", diffHunk: hunk, outdated: true })]

    expect(commentHunk(comments, "a")).toEqual({
      hunk,
      filename: "src/app.ts",
      line: 42,
      outdated: true,
      fromRoot: false,
    })
  })

  test("a reply borrows the thread's, which is what it is about anyway", () => {
    const comments = [
      comment({ id: "root", diffHunk: hunk, outdated: true }),
      comment({ id: "reply", inReplyTo: "root", body: "agreed" }),
    ]

    const found = commentHunk(comments, "reply")!
    expect(found.hunk).toBe(hunk)
    expect(found.fromRoot).toBe(true)
    expect(found.outdated).toBe(true)
  })

  test("a comment with no stored hunk has nothing to show", () => {
    expect(commentHunk([comment({ id: "a" })], "a")).toBeNull()
    expect(commentHunk([comment({ id: "a", diffHunk: "  \n " })], "a")).toBeNull()
  })

  test("a reply whose root has none has nothing either", () => {
    const comments = [comment({ id: "root" }), comment({ id: "reply", inReplyTo: "root" })]
    expect(commentHunk(comments, "reply")).toBeNull()
  })

  test("an unknown id is nothing, not a crash", () => {
    expect(commentHunk([comment({ id: "a", diffHunk: hunk })], "zzz")).toBeNull()
  })

  test("a comment that is not outdated still has its context", () => {
    const found = commentHunk([comment({ id: "a", diffHunk: hunk })], "a")!
    expect(found.outdated).toBe(false)
    expect(found.hunk).toBe(hunk)
  })
})

describe("the lines a thread is anchored on", () => {
  const added = "@@ -7,3 +7,5 @@ import { log } from './log'\n \n export function greet(name) {\n+  log(name)\n+  count++"

  test("are the hunk's last row for a comment on one line, numbered by the comment", () => {
    expect(anchoredLines(comment({ id: "a", line: 10, diffHunk: added }))).toEqual([{ number: 10, sign: "+", text: "  count++" }])
  })

  test("are as many rows as the range, each with its own number", () => {
    expect(anchoredLines(comment({ id: "a", line: 10, startLine: 8, diffHunk: added }))).toEqual([
      { number: 8, sign: " ", text: "export function greet(name) {" },
      { number: 9, sign: "+", text: "  log(name)" },
      { number: 10, sign: "+", text: "  count++" },
    ])
  })

  test("are the end of a range longer than the panel draws", () => {
    const lines = anchoredLines(comment({ id: "a", line: 10, startLine: 2, diffHunk: added }))
    expect(lines.map((line) => line.number)).toEqual([8, 9, 10])
  })

  test("leave a row of the other side between two of the range unnumbered, and do not count it toward the range", () => {
    const changed = "@@ -40,2 +40,2 @@\n context\n-  const old = 1\n+  const now = 2"
    expect(anchoredLines(comment({ id: "a", line: 41, startLine: 40, diffHunk: changed }))).toEqual([
      { number: 40, sign: " ", text: "context" },
      { number: null, sign: "-", text: "  const old = 1" },
      { number: 41, sign: "+", text: "  const now = 2" },
    ])
    // A removed row above the range's first line is not part of it.
    expect(anchoredLines(comment({ id: "a", line: 41, diffHunk: changed }))).toEqual([
      { number: 41, sign: "+", text: "  const now = 2" },
    ])
  })

  test("are numbered on the old side for a comment on a removed line", () => {
    const removed = "@@ -40,2 +40,1 @@\n context\n-  const old = 1"
    expect(anchoredLines(comment({ id: "a", line: 41, side: "LEFT", diffHunk: removed }))).toEqual([
      { number: 41, sign: "-", text: "  const old = 1" },
    ])
  })

  test("skip the hunk's header and git's note of a missing newline, and keep a blank line", () => {
    const blank = "@@ -1,2 +1,2 @@\n+first\n\n+last\n\\ No newline at end of file\n"
    expect(anchoredLines(comment({ id: "a", line: 3, startLine: 1, diffHunk: blank }))).toEqual([
      { number: 1, sign: "+", text: "first" },
      { number: 2, sign: " ", text: "" },
      { number: 3, sign: "+", text: "last" },
    ])
    expect(anchoredLines(comment({ id: "a", line: 9, startLine: 1, diffHunk: "@@ -1 +1 @@\n+only" }))).toHaveLength(1)
  })

  test("are none without a stored hunk", () => {
    expect(anchoredLines(comment({ id: "a" }))).toEqual([])
    expect(anchoredLines(comment({ id: "a", diffHunk: "\n" }))).toEqual([])
  })
})
