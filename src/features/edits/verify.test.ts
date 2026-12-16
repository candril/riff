import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import { editFiles } from "../../storage/edits"
import { hashLine } from "../../utils/line-hash"
import type { AgentThreadDispatch } from "../agent-threads/compose"
import { opencodePrompt } from "../agent-threads/invite"
import { routeMessage, withoutCommand } from "../agent-threads/route"
import { createAgentThreadsState } from "../agent-threads/state"
import type { AgentMessage, AgentThread } from "../agent-threads/types"
import { handEdit, pendingEdit } from "../../testing/edits"
import { createEditsState } from "./state"
import type { Edit } from "./types"
import { createVerifySettler, editLanded, verifyAnchor, verifyMessage, verifyOutcome, verifyPlan, verifyWithOpencode, VERIFY_HEADING } from "./verify"

const SOURCE = "gh:owner/repo#7"
const now = () => new Date("2026-12-16T10:00:00.000Z")

const A = pendingEdit("a", "src/a.ts", 3, ["const c = 4"], ["const c = 40"])
const B = pendingEdit("b", "src/b.ts", 1, ["x"], ["y", "z"])

const roots: string[] = []
let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "riff-edits-verify-"))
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

describe("the verify message", () => {
  test("on a PR asks to apply, build, test and push only when green, with every edit as a diff block", () => {
    const message = verifyMessage([A, B], "pr")
    expect(message.startsWith("/opencode\n\nVerify these edits from the review: apply them to the current head")).toBe(true)
    expect(message).toContain("Push only when all of it is green.")
    expect(message).toContain('the commit id and "tests green"')
    expect(message).toContain("```diff\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -3,1 +3,1 @@\n-const c = 4\n+const c = 40\n```")
    expect(message).toContain("```diff\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1,1 +1,2 @@\n-x\n+y\n+z\n```")
    // It goes to opencode as /oc does, the command taken out.
    expect(routeMessage(message, true)).toEqual({ to: "opencode" })
    expect(withoutCommand(message).startsWith(VERIFY_HEADING)).toBe(true)
  })

  test("locally asks to build and test the working copy, and to commit and push nothing", () => {
    const message = verifyMessage([handEdit("h", "src/a.ts", 3, ["c"], ["C"])], "local")
    expect(message).toContain("Verify these edits in the working copy")
    expect(message).toContain("do not commit or push")
    expect(message).not.toContain("Push only")
  })

  test("one edit's thread sits on its lines; several sit on the review as a whole", () => {
    expect(verifyAnchor([A])).toEqual({ filename: "src/a.ts", line: 3, side: "RIGHT", anchorHash: hashLine("const c = 4") })
    expect(verifyAnchor([A, B])).toBeNull()
    // A hand edit's thread sits on the lines it wrote, which are what the working copy reads.
    expect(verifyAnchor([handEdit("h", "src/a.ts", 3, ["c"], ["C", "D"])])).toEqual({
      filename: "src/a.ts",
      line: 4,
      startLine: 3,
      side: "RIGHT",
      anchorHash: hashLine("D"),
    })
  })
})

describe("verifyWithOpencode", () => {
  test("starts one thread to the linked session, whose prompt carries the edits and the terse rules, and marks every edit with it", async () => {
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

    const started = await verifyWithOpencode(
      { source: SOURCE, agentThreads, dispatch, edits, writer: threads, now, writeEdit: store.writeEdit },
      edits.list(),
      "pr"
    )

    expect(started).not.toBeNull()
    expect(asked.map((t) => t.id)).toEqual([started!.id])
    expect(started!.anchor).toBeNull()
    const prompt = opencodePrompt(asked[0]!, SOURCE)
    expect(prompt.split("\n")[0]).toBe(`riff thread ${started!.id} · owner/repo#7 · whole PR`)
    expect(prompt).toContain(`riff threads react ${started!.id.slice(0, 8)} 👀`)
    expect(prompt).toContain("you: Verify these edits from the review")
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
    const started = await verifyWithOpencode(
      { source: SOURCE, agentThreads: createAgentThreadsState(), dispatch, edits, writer: threadFiles(home), now, writeEdit: store.writeEdit },
      [A],
      "pr"
    )
    expect(chosen).toEqual([started!.id])
    expect(edits.list()[0]!.opencode).toEqual({ thread: started!.id })

    const none = await verifyWithOpencode({ source: SOURCE, agentThreads: createAgentThreadsState(), dispatch, edits, writer: threadFiles(home), now }, [], "pr")
    expect(none).toBeNull()
  })
})

describe("what the thread says", () => {
  const ask = (reactions?: AgentMessage["agentReactions"]) => [said("you", "/opencode Verify these edits", reactions)]

  test("👀 or nothing is running, ✅ green, ❌ or a failed (stopped) thread failed", () => {
    expect(verifyOutcome(thread("t", ask()))).toBe("running")
    expect(verifyOutcome(thread("t", ask(["eyes"]), "working"))).toBe("running")
    expect(verifyOutcome(thread("t", [...ask(["eyes", "done"]), said("opencode", "kqxyzwvu tests green")]))).toBe("green")
    expect(verifyOutcome(thread("t", [...ask(["eyes", "failed"]), said("opencode", "test foo failed")]))).toBe("failed")
    expect(verifyOutcome(thread("t", ask(["eyes"]), "failed"))).toBe("failed")
  })

  test("riff's agent answering in opencode's place (the picker dismissed) hands them back", () => {
    expect(verifyOutcome(thread("t", [...ask(), said("riff", "I can't run tests.")], "done"))).toBe("failed")
  })
})

describe("landed", () => {
  const lines = (text: string[] | null | undefined) => () => text

  test("a new head carrying the edit's written lines, near where it wrote them", () => {
    expect(editLanded(A, "head2", lines(["a", "b", "const c = 40", "d"]))).toBe(true)
    expect(editLanded(A, "head2", lines(["x", "a", "b", "const c = 40", "d"]))).toBe(true)
    expect(editLanded(A, "head2", lines(["a", "b", "const c = 4", "d"]))).toBe(false)
  })

  test("never on the head it was made on, or a file riff has not read", () => {
    expect(editLanded(A, "head1", lines(["a", "b", "const c = 40", "d"]))).toBe(false)
    expect(editLanded(A, null, lines(["a", "b", "const c = 40", "d"]))).toBe(false)
    expect(editLanded(A, "head2", lines(undefined))).toBe(false)
  })

  test("a deletion, once its lines are gone", () => {
    const deletion = pendingEdit("d", "src/a.ts", 4, ["const d = 5"], [])
    expect(editLanded(deletion, "head2", lines(["a", "b", "c"]))).toBe(true)
    expect(editLanded(deletion, "head2", lines(["a", "b", "c", "const d = 5"]))).toBe(false)
  })
})

describe("settling the edits with opencode", () => {
  const T = "thread-1"
  const marked = (edit: Edit): Edit => ({ ...edit, opencode: { thread: T } })
  const LANDED_HEAD = ["a", "b", "const c = 40", "d"]

  test("the plan: landed when green and the head has it, back when failed, verified for hand edits, else left", () => {
    const green = thread(T, [said("you", "v", ["done"])])
    const head = (path: string) => (path === "src/a.ts" ? LANDED_HEAD : ["x"])
    expect(verifyPlan([marked(A), marked(B)], [green], "head2", head)).toEqual({ landed: [marked(A)], back: [], verified: [] })
    expect(verifyPlan([marked(A)], [thread(T, [said("you", "v", ["failed"])])], "head2", head)).toEqual({ landed: [], back: [marked(A)], verified: [] })
    const hand = marked(handEdit("h", "src/a.ts", 3, ["c"], ["C"]))
    expect(verifyPlan([hand], [green], null, head)).toEqual({ landed: [], back: [], verified: [hand] })
    // Its thread not loaded (yet): left as it is. An edit riff alone has: never in the plan.
    expect(verifyPlan([marked(A), A], [], "head2", head)).toEqual({ landed: [], back: [], verified: [] })
  })

  async function settler(stored: Edit[], threads: AgentThread[], head: string, fileLines: readonly string[]) {
    const store = editFiles(home)
    for (const edit of stored) await store.writeEdit(SOURCE, edit)
    const edits = createEditsState(() => store.loadEdits(SOURCE), () => head)
    await edits.load()
    const toasts: string[] = []
    let rendered = 0
    let list = threads
    const settle = createVerifySettler({
      source: () => SOURCE,
      edits,
      threads: () => list,
      head: () => head,
      lines: () => (path) => (path === "src/a.ts" ? fileLines : undefined),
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

  test("pending → with opencode → landed: ✅ and the pushed head carrying it drops it, with a toast", async () => {
    const s = await settler([marked(A)], [thread(T, [said("you", "v", ["eyes"])], "working")], "head2", LANDED_HEAD)
    expect(s.edits.counts()).toMatchObject({ withOpencode: 1, failed: 0, stale: 0 })
    s.settle.check()
    expect(s.rendered()).toBe(0)
    s.setThreads([thread(T, [said("you", "v", ["eyes", "done"]), said("opencode", "kqxyzwvu tests green")], "done")])
    await s.settled()
    expect(s.toasts).toEqual(["1 edit landed"])
    expect(s.edits.list()).toEqual([])
    expect(await s.store.loadEdits(SOURCE)).toEqual([])
  })

  test("✅ before the head carries it keeps waiting, still with opencode", async () => {
    const s = await settler([marked(A)], [thread(T, [said("you", "v", ["done"])])], "head1", ["a", "b", "const c = 4", "d"])
    s.settle.check()
    expect(s.rendered()).toBe(0)
    expect(s.edits.counts().withOpencode).toBe(1)
  })

  test("❌ or a stop hands the edits back as plain pending ones", async () => {
    for (const ended of [thread(T, [said("you", "v", ["failed"])]), thread(T, [said("you", "v")], "failed")]) {
      const s = await settler([marked(A)], [ended], "head1", ["a", "b", "const c = 4", "d"])
      await s.settled()
      expect(s.toasts).toEqual(["opencode did not verify 1 edit: back to pending"])
      expect(s.edits.list()).toEqual([A])
      expect((await s.store.loadEdits(SOURCE))[0]).not.toHaveProperty("opencode")
      expect(s.edits.counts()).toMatchObject({ pending: 1, withOpencode: 0 })
      for (const edit of await s.store.loadEdits(SOURCE)) await s.store.deleteEdit(SOURCE, edit.id)
    }
  })

  test("a hand edit opencode tested green is kept, marked verified", async () => {
    const hand = marked(handEdit("h", "src/a.ts", 3, ["const c = 4"], ["const c = 40"]))
    const s = await settler([hand], [thread(T, [said("you", "v", ["done"])])], "change1", LANDED_HEAD)
    await s.settled()
    expect(s.toasts).toEqual(["1 hand edit verified: tests green"])
    expect(s.edits.list()[0]!.opencode).toEqual({ thread: T, verified: true })
    expect(s.edits.counts()).toMatchObject({ hand: 0, withOpencode: 0, verified: 1 })
    // Verified is where it ends: nothing more to settle.
    s.settle.check()
    expect(s.rendered()).toBe(1)
  })
})
