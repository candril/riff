import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import { editFiles } from "../../storage/edits"
import { hashLine } from "../../utils/line-hash"
import type { AgentThreadDispatch } from "../agent-threads/compose"
import { opencodePrompt } from "../agent-threads/invite"
import { routeMessage } from "../agent-threads/route"
import { createAgentThreadsState } from "../agent-threads/state"
import type { AgentMessage, AgentThread } from "../agent-threads/types"
import { handEdit, pendingEdit } from "../../testing/edits"
import { createEditsState } from "./state"
import type { Edit } from "./types"
import { createHandoffSettler, handoffAnchor, handoffMessage, handoffOutcome, handoffPlan, handToOpencode } from "./handoff"
import { handoffAsks } from "./handoff-line"
import { agentThreadStatuses } from "../agent-threads/adapter"

const SOURCE = "gh:owner/repo#7"
const now = () => new Date("2026-12-16T10:00:00.000Z")

const A = pendingEdit("a", "src/a.ts", 3, ["const c = 4"], ["const c = 40"])
const B = pendingEdit("b", "src/b.ts", 1, ["x"], ["y", "z"])

const roots: string[] = []
let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "riff-edits-handoff-"))
  roots.push(home)
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const said = (author: AgentMessage["author"], body: string, agentReactions?: AgentMessage["agentReactions"]): AgentMessage => ({
  author,
  at: "2026-12-16T10:00:00.000Z",
  body,
  ...(agentReactions ? { agentReactions } : {}),
})

const thread = (id: string, messages: AgentMessage[], state: AgentThread["state"] = "idle"): AgentThread => ({
  id,
  anchor: null,
  resolved: false,
  state,
  summary: null,
  messages,
})

describe("the handover message", () => {
  test("on a PR: one line, then every edit as a diff block, nothing else", () => {
    expect(handoffMessage([A, B], "pr")).toBe(
      [
        "/oc make this work (my edits are a hint); ask here if unclear, push when green.",
        "",
        "```diff\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,1 +3,1 @@\n-const c = 4\n+const c = 40\n```",
        "",
        "```diff\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,1 +1,2 @@\n-x\n+y\n+z\n```",
      ].join("\n")
    )
    // It goes to opencode as /oc does, the command taken out.
    expect(routeMessage(handoffMessage([A], "pr"), true)).toEqual({ to: "opencode" })
  })

  test("locally: don't commit, no push", () => {
    expect(handoffMessage([handEdit("h", "src/a.ts", 3, ["c"], ["C"])], "local")).toBe(
      "/oc make this work (my edits are a hint); ask here if unclear, don't commit.\n\n```diff\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,1 +3,1 @@\n-c\n+C\n```"
    )
  })

  test("one edit's thread sits on its lines; several sit on the review as a whole", () => {
    expect(handoffAnchor([A])).toEqual({ filename: "src/a.ts", line: 3, side: "RIGHT", anchorHash: hashLine("const c = 4") })
    expect(handoffAnchor([A, B])).toBeNull()
    // A hand edit's thread sits on the lines it wrote, which are what the working copy reads.
    expect(handoffAnchor([handEdit("h", "src/a.ts", 3, ["c"], ["C", "D"])])).toEqual({
      filename: "src/a.ts",
      line: 4,
      startLine: 3,
      side: "RIGHT",
      anchorHash: hashLine("D"),
    })
  })
})

describe("handToOpencode", () => {
  test("starts one thread to the linked session, whose prompt carries the line and the edits, and marks every edit with it", async () => {
    const threads = threadFiles(home)
    const store = editFiles(home)
    for (const edit of [A, B]) await store.writeEdit(SOURCE, edit)
    const edits = createEditsState(() => store.loadEdits(SOURCE))
    await edits.load()
    const agentThreads = createAgentThreadsState()
    agentThreads.setLinkedSession("ses_1")
    const asked: StoredAgentThread[] = []
    const dispatch: AgentThreadDispatch = {
      toRiff() {
        throw new Error("riff's agent must not answer")
      },
      toOpencode: (t) => void asked.push(t),
    }

    const started = await handToOpencode(
      { source: SOURCE, agentThreads, dispatch, edits, writer: threads, now, writeEdit: store.writeEdit },
      edits.list(),
      "pr"
    )

    expect(started).not.toBeNull()
    expect(asked.map((t) => t.id)).toEqual([started!.id])
    expect(started!.anchor).toBeNull()
    const prompt = opencodePrompt(asked[0]!, SOURCE)
    expect(prompt.split("\n")[0]).toBe(`riff thread ${started!.id} · owner/repo#7 · whole PR`)
    expect(prompt).toContain("you: make this work (my edits are a hint); ask here if unclear, push when green.")
    expect(prompt).toContain("+const c = 40")
    expect(prompt).toContain("+z")
    // Still pending, now with opencode, in the store and in the state.
    expect((await store.loadEdits(SOURCE)).map((e) => [e.id, e.opencode])).toEqual([
      ["a", { thread: started!.id }],
      ["b", { thread: started!.id }],
    ])
    expect(edits.counts()).toMatchObject({ pending: 0, withOpencode: 2 })
  })

  test("with no session linked, the picker is asked, as /oc does; no thread made leaves the edits as they were", async () => {
    const store = editFiles(home)
    await store.writeEdit(SOURCE, A)
    const edits = createEditsState(() => store.loadEdits(SOURCE))
    await edits.load()
    const chosen: string[] = []
    const dispatch: AgentThreadDispatch = { toRiff() {}, toOpencode() {}, chooseOpencode: (t) => void chosen.push(t.id) }
    const started = await handToOpencode(
      { source: SOURCE, agentThreads: createAgentThreadsState(), dispatch, edits, writer: threadFiles(home), now, writeEdit: store.writeEdit },
      [A],
      "pr"
    )
    expect(chosen).toEqual([started!.id])
    expect(edits.list()[0]!.opencode).toEqual({ thread: started!.id })

    const none = await handToOpencode({ source: SOURCE, agentThreads: createAgentThreadsState(), dispatch, edits, writer: threadFiles(home), now }, [], "pr")
    expect(none).toBeNull()
  })
})

const HANDOFF = "/oc make this work (my edits are a hint); ask here if unclear, push when green.\n\n```diff\n```"

describe("what the thread says", () => {
  const ask = (reactions?: AgentMessage["agentReactions"]) => [said("you", HANDOFF, reactions)]

  test("👀 or nothing is running, ✅ done, ❌ or a failed (stopped) thread failed", () => {
    expect(handoffOutcome(thread("t", ask()))).toBe("running")
    expect(handoffOutcome(thread("t", ask(["eyes"]), "working"))).toBe("running")
    expect(handoffOutcome(thread("t", [...ask(["eyes", "done"]), said("opencode", "kqxyzwvu pushed")]))).toBe("done")
    expect(handoffOutcome(thread("t", [...ask(["eyes", "failed"]), said("opencode", "test foo failed")]))).toBe("failed")
    expect(handoffOutcome(thread("t", ask(["eyes"]), "failed"))).toBe("failed")
  })

  test("opencode's reply without ✅ or ❌ is a question: asking, until the reviewer answers", () => {
    const asking = thread("t", [...ask(["eyes"]), said("opencode", "Keep the old name as an alias?")], "done")
    expect(handoffOutcome(asking)).toBe("asking")
    expect(handoffAsks(asking)).toBe(true)
    const answered = thread("t", [...asking.messages, said("you", "/oc yes")])
    expect(handoffOutcome(answered)).toBe("running")
    expect(handoffAsks(answered)).toBe(false)
  })

  test("riff's agent answering in opencode's place (the picker dismissed) hands them back", () => {
    expect(handoffOutcome(thread("t", [...ask(), said("riff", "I can't run tests.")], "done"))).toBe("failed")
  })

  test("the agent panel shows a hand-off waiting on the reviewer, and no other thread that way", () => {
    const asking = thread("t", [...ask(["eyes"]), said("opencode", "Keep the old name?")], "done")
    expect(agentThreadStatuses([asking]).get("t#1")).toEqual({ state: "asking", summary: null })
    const plain = thread("p", [said("you", "/oc what does this do?"), said("opencode", "It parses.")], "done")
    expect(agentThreadStatuses([plain]).get("p#1")).toEqual({ state: "done", summary: null })
  })
})

describe("settling the edits with opencode", () => {
  const T = "thread-1"
  const marked = (edit: Edit): Edit => ({ ...edit, opencode: { thread: T } })
  const ended = (reaction: "done" | "failed") => thread(T, [said("you", HANDOFF, ["eyes", reaction])])

  test("the plan: done on ✅ with a newer head, whatever its lines; back when failed; hand edits marked; else left", () => {
    expect(handoffPlan([marked(A), marked(B)], [ended("done")], "head2")).toEqual({ done: [marked(A), marked(B)], back: [], verified: [] })
    expect(handoffPlan([marked(A)], [ended("done")], "head1")).toEqual({ done: [], back: [], verified: [] })
    expect(handoffPlan([marked(A)], [ended("done")], null)).toEqual({ done: [], back: [], verified: [] })
    expect(handoffPlan([marked(A)], [ended("failed")], "head2")).toEqual({ done: [], back: [marked(A)], verified: [] })
    const hand = marked(handEdit("h", "src/a.ts", 3, ["c"], ["C"]))
    expect(handoffPlan([hand], [ended("done")], null)).toEqual({ done: [], back: [], verified: [hand] })
    // Its thread not loaded (yet): left as it is. An edit riff alone has: never in the plan.
    expect(handoffPlan([marked(A), A], [], "head2")).toEqual({ done: [], back: [], verified: [] })
  })

  async function settler(stored: Edit[], threads: AgentThread[], head: string) {
    const store = editFiles(home)
    for (const edit of stored) await store.writeEdit(SOURCE, edit)
    const edits = createEditsState(() => store.loadEdits(SOURCE), () => head)
    await edits.load()
    const toasts: string[] = []
    let rendered = 0
    let list = threads
    const settle = createHandoffSettler({
      source: () => SOURCE,
      edits,
      threads: () => list,
      head: () => head,
      toast: { show: (message) => void toasts.push(message) },
      render: () => void rendered++,
      store,
    })
    const settled = async () => {
      const before = rendered
      settle.check()
      for (let i = 0; i < 100 && rendered === before; i++) await Bun.sleep(1)
    }
    return { store, edits, toasts, settle, settled, setThreads: (next: AgentThread[]) => (list = next), rendered: () => rendered }
  }

  test("pending → with opencode → done: ✅ and a newer head drop it without its lines in the head, with a toast", async () => {
    const s = await settler([marked(A)], [thread(T, [said("you", HANDOFF, ["eyes"])], "working")], "head2")
    expect(s.edits.counts()).toMatchObject({ withOpencode: 1, failed: 0, stale: 0 })
    s.settle.check()
    expect(s.rendered()).toBe(0)
    s.setThreads([thread(T, [said("you", HANDOFF, ["eyes", "done"]), said("opencode", "kqxyzwvu pushed, renamed it differently")], "done")])
    await s.settled()
    expect(s.toasts).toEqual(["1 edit handed off, done"])
    expect(s.edits.list()).toEqual([])
    expect(await s.store.loadEdits(SOURCE)).toEqual([])
  })

  test("a question keeps the edits with opencode", async () => {
    const s = await settler([marked(A)], [thread(T, [said("you", HANDOFF, ["eyes"]), said("opencode", "Keep the old name?")], "done")], "head2")
    s.settle.check()
    expect(s.rendered()).toBe(0)
    expect(s.edits.counts()).toMatchObject({ pending: 0, withOpencode: 1 })
  })

  test("✅ before a newer head loads keeps waiting, still with opencode", async () => {
    const s = await settler([marked(A)], [ended("done")], "head1")
    s.settle.check()
    expect(s.rendered()).toBe(0)
    expect(s.edits.counts().withOpencode).toBe(1)
  })

  test("❌ or a stop hands the edits back as plain pending ones", async () => {
    for (const end of [ended("failed"), thread(T, [said("you", HANDOFF)], "failed")]) {
      const s = await settler([marked(A)], [end], "head1")
      await s.settled()
      expect(s.toasts).toEqual(["1 edit back from opencode: pending again"])
      expect(s.edits.list()).toEqual([A])
      expect((await s.store.loadEdits(SOURCE))[0]).not.toHaveProperty("opencode")
      expect(s.edits.counts()).toMatchObject({ pending: 1, withOpencode: 0 })
      for (const edit of await s.store.loadEdits(SOURCE)) await s.store.deleteEdit(SOURCE, edit.id)
    }
  })

  test("a hand edit's thread ending ✅ keeps it, marked done", async () => {
    const hand = marked(handEdit("h", "src/a.ts", 3, ["const c = 4"], ["const c = 40"]))
    const s = await settler([hand], [ended("done")], "change1")
    await s.settled()
    expect(s.toasts).toEqual(["1 edit handed off, done"])
    expect(s.edits.list()[0]!.opencode).toEqual({ thread: T, verified: true })
    expect(s.edits.counts()).toMatchObject({ hand: 0, withOpencode: 0, verified: 1 })
    // Done is where it ends: nothing more to settle.
    s.settle.check()
    expect(s.rendered()).toBe(1)
  })
})
