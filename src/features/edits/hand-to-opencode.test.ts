import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import { editFiles } from "../../storage/edits"
import { hashLine, hashLines } from "../../utils/line-hash"
import type { AgentThreadDispatch } from "../agent-threads/compose"
import { createAgentThreadsState } from "../agent-threads/state"
import { editThreadAnchor, handToOpencode, handToOpencodeMessage } from "./hand-to-opencode"
import { createEditsState } from "./state"
import type { Edit } from "./types"

const SOURCE = "gh:owner/repo#7"
const now = () => new Date("2026-12-15T10:00:00.000Z")

const edit: Edit = {
  id: "e1",
  kind: "pending",
  path: "src/a.ts",
  base: "head",
  startLine: 41,
  endLine: 42,
  before: ["  if (a > b) {", "    x()"],
  after: ["  if (a >= b) {"],
  beforeHash: hashLines(["  if (a > b) {", "    x()"]),
  capture: "c1",
  created: "2026-12-15T09:00:00.000Z",
  state: { kind: "failed", reason: "lines not found" },
}

const roots: string[] = []
let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "riff-edits-opencode-"))
  roots.push(home)
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

describe("handToOpencode", () => {
  test("starts a thread on the edit's lines asking opencode to apply it, then removes the edit", async () => {
    const threads = threadFiles(home)
    const store = editFiles(home)
    await store.writeEdit(SOURCE, edit)
    const edits = createEditsState(() => store.loadEdits(SOURCE))
    await edits.load()
    const agentThreads = createAgentThreadsState()
    agentThreads.setLinkedSession("ses_1")
    const asked: StoredAgentThread[] = []
    const dispatch: AgentThreadDispatch = {
      toRiff() {
        throw new Error("riff's agent must not answer")
      },
      toOpencode: (thread) => void asked.push(thread),
    }

    const thread = await handToOpencode(
      { source: SOURCE, agentThreads, dispatch, edits, writer: threads, now, deleteEdit: store.deleteEdit },
      edit
    )

    expect(thread).not.toBeNull()
    expect(asked.map((t) => t.id)).toEqual([thread!.id])
    expect(thread!.anchor).toEqual({ filename: "src/a.ts", line: 42, startLine: 41, side: "RIGHT", anchorHash: hashLine("    x()") })
    const body = thread!.messages[0]!.body
    expect(body.startsWith("/opencode\n")).toBe(true)
    expect(body).toContain("```diff\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -41,2 +41,1 @@\n-  if (a > b) {\n-    x()\n+  if (a >= b) {\n```")
    expect(body.endsWith("apply this to the current head")).toBe(true)
    expect(await threads.loadAgentThreads(SOURCE)).toHaveLength(1)
    expect(await store.loadEdits(SOURCE)).toEqual([])
    expect(edits.list()).toEqual([])
  })

  test("with no session chosen, the reader is asked to pick one, as /opencode in the composer does", async () => {
    const store = editFiles(home)
    await store.writeEdit(SOURCE, edit)
    const chosen: string[] = []
    const dispatch: AgentThreadDispatch = { toRiff() {}, toOpencode() {}, chooseOpencode: (t) => void chosen.push(t.id) }
    const thread = await handToOpencode(
      { source: SOURCE, agentThreads: createAgentThreadsState(), dispatch, edits: createEditsState(), writer: threadFiles(home), now, deleteEdit: store.deleteEdit },
      edit
    )
    expect(chosen).toEqual([thread!.id])
    expect(await store.loadEdits(SOURCE)).toEqual([])
  })

  test("an insertion is anchored on the line it goes below, unhashed", () => {
    const insertion: Edit = { ...edit, startLine: 4, endLine: 3, before: [], after: ["new"] }
    expect(editThreadAnchor(insertion)).toEqual({ filename: "src/a.ts", line: 3, side: "RIGHT" })
    expect(handToOpencodeMessage(insertion)).toContain("@@ -3,0 +4,1 @@\n+new")
  })
})
