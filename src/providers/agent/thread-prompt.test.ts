import { expect, test } from "bun:test"
import type { AgentMessage } from "../../features/agent-threads/types"
import { TWO_FILES } from "../../testing/diffs"
import { parseDiff } from "../../utils/diff-parser"
import { anchorPlace, anchorPosition, THREAD_REPLY, threadPrompt } from "./thread-prompt"

const files = parseDiff(TWO_FILES)

const you = (body: string, at = "2026-12-14T10:00:00.000Z"): AgentMessage => ({ author: "you", at, body })
const riff = (body: string, at = "2026-12-14T10:01:00.000Z"): AgentMessage => ({ author: "riff", at, body })
const opencode = (body: string, at = "2026-12-14T10:05:00.000Z"): AgentMessage => ({ author: "opencode", at, body })

test("a thread's place reads as a comment's: a line, a range, the old side, or the PR", () => {
  expect(anchorPlace({ filename: "src/a.ts", line: 4, side: "RIGHT" })).toBe("src/a.ts:4")
  expect(anchorPlace({ filename: "src/a.ts", line: 4, startLine: 2, side: "RIGHT" })).toBe("src/a.ts:2-4")
  expect(anchorPlace({ filename: "src/a.ts", line: 2, side: "LEFT" })).toBe("src/a.ts:2 (old)")
  expect(anchorPlace(null)).toBe("the PR as a whole")
})

test("the anchor goes as a position with its hunk, the anchored line under the cursor", () => {
  const position = anchorPosition({ filename: "src/greet.ts", line: 2, side: "RIGHT" }, files)
  expect(position?.hunkHeader).toBe("@@ -1,5 +1,5 @@")
  expect(position?.excerpt[position.cursorIndex!]).toMatchObject({ kind: "added", newLine: 2 })
  expect(position?.side).toBe("new")
  expect(position?.label).toBe("src/greet.ts:2")
})

test("an old-side range anchors on the old line and carries its selection", () => {
  const position = anchorPosition({ filename: "src/greet.ts", line: 2, startLine: 1, side: "LEFT" }, files)
  expect(position?.side).toBe("old")
  expect(position?.selection).toEqual({ start: 1, end: 2 })
  expect(position?.excerpt[position.cursorIndex!]).toMatchObject({ kind: "removed", oldLine: 2 })
})

test("a line the diff no longer shows keeps its place without an excerpt; a PR-level thread has none", () => {
  const gone = anchorPosition({ filename: "src/gone.ts", line: 9, side: "RIGHT" }, files)
  expect(gone).toMatchObject({ path: "src/gone.ts", line: 9, excerpt: [] })
  expect(gone?.hunkHeader).toBeUndefined()
  expect(anchorPosition(null, files)).toBeNull()
})

test("the full transcript names every author and gives opencode's summary with its result", () => {
  const thread = {
    id: "t1",
    anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" as const },
    summary: "edited 2 files",
    messages: [you("why a template?"), riff("it reads better"), you("/opencode switch back"), opencode("Switched back, pushed.")],
  }
  const prompt = threadPrompt(thread, thread.messages, "full")
  expect(prompt).toContain("Agent thread t1, on src/greet.ts:2.")
  expect(prompt).toContain("--- you (the reviewer), 2026-12-14 10:00\nwhy a template?")
  expect(prompt).toContain("--- riff (you, riff's agent), 2026-12-14 10:01\nit reads better")
  expect(prompt).toContain(
    "--- opencode (the session that wrote the PR), 2026-12-14 10:05 - it reports: edited 2 files\nSwitched back, pushed.",
  )
  expect(prompt.endsWith(THREAD_REPLY)).toBe(true)
})

test("every turn caps riff's answer in words, since sentences wrap past three lines in the panel", () => {
  expect(THREAD_REPLY).toContain("40 words at most")
  expect(THREAD_REPLY).toContain("one or two short sentences")
  expect(THREAD_REPLY).toContain("no lists or headings")
  const thread = { id: "t4", anchor: null, summary: null, messages: [you("why?"), riff("because"), you("and?")] }
  expect(threadPrompt(thread, thread.messages.slice(2), "new").endsWith(THREAD_REPLY)).toBe(true)
})

test("what is new carries only those messages, and the summary only on opencode's latest", () => {
  const first = opencode("Renamed it.", "2026-12-14T10:05:00.000Z")
  const latest = opencode("Reverted the rename.", "2026-12-14T10:09:00.000Z")
  const thread = { id: "t2", anchor: null, summary: "edited 1 file", messages: [you("a"), first, you("b"), latest, you("and now?")] }
  const prompt = threadPrompt(thread, thread.messages.slice(1), "new")
  expect(prompt.startsWith("New in agent thread t2 since your last answer:")).toBe(true)
  expect(prompt).not.toContain("\na\n")
  expect(prompt).toContain("10:05\nRenamed it.")
  expect(prompt).toContain("10:09 - it reports: edited 1 file\nReverted the rename.")
  expect(prompt).toContain("and now?")
})

test("a PR-level thread says so", () => {
  const thread = { id: "t3", anchor: null, summary: null, messages: [you("is this ready?")] }
  expect(threadPrompt(thread, thread.messages, "full")).toContain("Agent thread t3, on the PR as a whole.")
})

test("a /oc message riff's agent answers is one no opencode session received, and the prompt says so", () => {
  // As isomorph#13443's thread had it: the picker dismissed, the message fell to riff's agent.
  const thread = { id: "9a4ca547", anchor: null, summary: null, messages: [you("/oc define closer to the source and push w/o asking")] }
  expect(threadPrompt(thread, thread.messages, "full")).toContain("no opencode session received it")
  const asked = { ...thread, messages: [you("what does this do?")] }
  expect(threadPrompt(asked, asked.messages, "full")).not.toContain("no opencode session received it")
  const answered = { ...thread, messages: [you("fix it /oc"), opencode("done")] }
  expect(threadPrompt(answered, answered.messages, "full")).not.toContain("no opencode session received it")
})
