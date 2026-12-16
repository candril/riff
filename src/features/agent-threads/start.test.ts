import { expect, test } from "bun:test"
import { commentScope } from "../../diff-rows/comment-scope"
import { diffFile } from "../../diff-rows/fixtures"
import { createInitialState, type AppState } from "../../state"
import { createCursorState } from "../../vim-diff/cursor-state"
import { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import type { AgentThreadAnchor } from "./types"
import { startAgentThreadFromDiff } from "./start"

// Lines 3-9 are not in the diff: a `7 lines` fold row between the hunks, and `rest of the file` after them.
const file = diffFile("s.ts", ["@@ -1,2 +1,2 @@", " a", "-b", "+B", "@@ -10,2 +10,2 @@", " j", "-k", "+K"])
const other = diffFile("t.ts", ["@@ -1,1 +1,1 @@", "-x", "+X"])

function setup(source = "gh:o/r#1") {
  const mapping = new DiffLineMapping([file, other], "all")
  let state: AppState = createInitialState([file, other], [], source, "", null, null, [], source.startsWith("gh:") ? "pr" : "local")
  let vim: VimCursorState = createCursorState()
  const toasts: string[] = []
  const composed: Array<AgentThreadAnchor | null> = []
  const deps = {
    getState: () => state,
    setState: (update: (s: AppState) => AppState) => void (state = update(state)),
    getVimState: () => vim,
    setVimState: (next: VimCursorState) => void (vim = next),
    getLineMapping: () => mapping,
    getCommentScope: () => commentScope(vim, null),
    render: () => {},
    toast: { show: (message: string) => void toasts.push(message) },
    agentThreads: {
      show: () => {},
      compose: (target: { kind: "new"; anchor: AgentThreadAnchor | null }) => void composed.push(target.anchor),
    },
  }
  const rowOf = (predicate: (content: string, type: string) => boolean) => mapping.allLines.findIndex((l) => predicate(l.content, l.type))
  const press = (row: number) => {
    vim = { ...vim, line: row }
    return startAgentThreadFromDiff(deps as never)
  }
  return { press, rowOf, toasts, composed }
}

test("A on a fold row starts the thread on the first line below the fold", () => {
  const s = setup()
  const fold = s.rowOf((content, type) => type === "divider" && content === "7 lines")
  expect(fold).toBeGreaterThan(0)
  expect(s.press(fold)).toBe(true)
  expect(s.composed).toEqual([expect.objectContaining({ filename: "s.ts", line: 10, side: "RIGHT" })])
  expect(s.toasts).toEqual([])
})

test("A on a fold with no line of its file below says so instead of doing nothing", () => {
  const s = setup()
  const rest = s.rowOf((content, type) => type === "divider" && content === "rest of the file")
  expect(rest).toBeGreaterThan(0)
  expect(s.press(rest)).toBe(false)
  expect(s.composed).toEqual([])
  expect(s.toasts).toEqual(["No line here for an agent thread: move onto one"])
})

test("A on a file header toasts why; off a review with agent threads it toasts that", () => {
  const s = setup()
  expect(s.press(s.rowOf((_, type) => type === "file-header"))).toBe(false)
  expect(s.toasts).toEqual(["No line here for an agent thread: move onto one"])

  const files = setup("files:/tmp/x")
  expect(files.press(files.rowOf((content) => content === "B"))).toBe(false)
  expect(files.toasts).toEqual(["No agent threads in this review"])
})
