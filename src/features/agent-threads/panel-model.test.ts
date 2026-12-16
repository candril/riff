import { describe, expect, test } from "bun:test"
import { SPINNER_FRAMES, statusChip, textOf, type ThreadCommentModel } from "../../components/thread-panel-model"
import { theme } from "../../theme"
import { agentModel, agentThread } from "../../testing/agent-threads"
import type { AgentThread } from "./types"
import type { AgentPanelView } from "./adapter"

import { AGENT_NOW as NOW } from "../../testing/agent-threads"

const SPIN = SPINNER_FRAMES[Math.floor(NOW / 100) % SPINNER_FRAMES.length]!

/** The comments of the open thread `key`, by key, with their author row's notes as text. */
function rowsOf(model: ReturnType<typeof agentModel>, key: string): { key: string; author: string; notes: string; body: string }[] {
  return model.threads
    .find((t) => t.key === key)!
    .comments.map((c: ThreadCommentModel) => ({ key: c.key, author: c.author, notes: textOf(c.notes), body: c.bodyText }))
}

const asked = (fields: Partial<AgentThread> = {}) =>
  agentThread("t1", {
    anchor: null,
    messages: [
      { author: "you", at: "2026-12-14T11:50:00Z", body: "hi there" },
      { author: "riff", at: "2026-12-14T11:51:00Z", body: "hello" },
      { author: "you", at: "2026-12-14T11:52:00Z", body: "/opencode set the status" },
    ],
    ...fields,
  })

describe("statusChip", () => {
  test("each state has its sign and colour; idle has no chip", () => {
    expect(statusChip({ state: "queued", summary: null }, NOW)).toEqual([{ text: `${SPIN} queued`, fg: theme.yellow }])
    expect(statusChip({ state: "done", summary: null }, NOW)[0]!.text).toBe("✓ done")
    expect(statusChip({ state: "failed", summary: null }, NOW)).toEqual([{ text: "✗ failed", fg: theme.red }])
    expect(statusChip({ state: "working", summary: null }, NOW)[0]!.fg).toBe(theme.sapphire)
    expect(statusChip({ state: "thinking", summary: null }, NOW)).toEqual([{ text: `${SPIN} thinking`, fg: theme.sapphire }])
    expect(statusChip({ state: "idle", summary: null }, NOW)).toEqual([])
  })

  test("what opencode touched follows done", () => {
    expect(textOf(statusChip({ state: "done", summary: "edited 3 files" }, NOW))).toBe("✓ done · edited 3 files")
  })

  test("the spinner turns one frame per tenth of a second of the pass's clock", () => {
    const at = (now: number) => statusChip({ state: "working", summary: null }, now)[0]!.text
    expect(at(0)).toBe(`${SPINNER_FRAMES[0]} working`)
    expect(at(100)).toBe(`${SPINNER_FRAMES[1]} working`)
    expect(at(SPINNER_FRAMES.length * 100)).toBe(`${SPINNER_FRAMES[0]} working`)
  })
})

describe("the agent panel's model", () => {
  test("riff's pending row ends the thread: thinking before its first word, then the streamed text", () => {
    const thinking = rowsOf(agentModel([asked()], {}, { streaming: new Map([["t1", ""]]) }), "t1")
    expect(thinking.at(-1)).toMatchObject({ key: "t1#streaming", author: "riff", body: "" })
    expect(thinking.at(-1)!.notes).toContain(`${SPIN} thinking`)
    // Nothing on the reviewer's own messages.
    for (const row of thinking.slice(0, -1)) expect(row.notes).not.toMatch(/thinking|working|queued/)

    const streaming = rowsOf(agentModel([asked()], {}, { streaming: new Map([["t1", "Looking at the"]]) }), "t1")
    expect(streaming.at(-1)).toMatchObject({ key: "t1#streaming", author: "riff", body: "Looking at the" })
    expect(streaming.at(-1)!.notes).toContain(`${SPIN} answering`)
  })

  test.each([
    ["a line thread", { filename: "src/greet.ts", line: 3, side: "RIGHT" as const }],
    ["a PR thread", null],
  ])("on %s opencode's pending row ends the thread, queued then working", (_, anchor) => {
    for (const state of ["queued", "working"] as const) {
      const rows = rowsOf(agentModel([asked({ anchor, state })]), "t1")
      expect(rows.map((r) => r.key)).toEqual(["t1", "t1#1", "t1#2", "t1#opencode"])
      expect(rows.at(-1)).toMatchObject({ author: "opencode", body: "" })
      expect(rows.at(-1)!.notes).toContain(`${SPIN} ${state}`)
      for (const row of rows.slice(0, -1)) expect(row.notes).not.toContain(state)
    }
  })

  test("a failure says why on opencode's row, as its text, and the row has no time", () => {
    const model = agentModel([asked({ state: "failed", summary: "the session is gone" })])
    const rows = rowsOf(model, "t1")
    expect(rows.at(-1)).toMatchObject({ key: "t1#opencode", author: "opencode", body: "the session is gone" })
    expect(rows.at(-1)!.notes).toContain("✗ failed")
    expect(model.threads[0]!.comments.at(-1)!.time).toBe("")
  })

  test("a thread the reader stopped says ✗ stopped on opencode's row, with no reason under it", () => {
    const rows = rowsOf(agentModel([asked({ state: "failed", summary: "stopped" })]), "t1")
    expect(rows.at(-1)).toMatchObject({ key: "t1#opencode", author: "opencode", body: "" })
    expect(rows.at(-1)!.notes).toContain("✗ stopped")
    expect(rows.at(-1)!.notes).not.toContain("failed")
  })

  test("the pending row goes once the answer is stored, and the answer says done", () => {
    const answered = asked({
      state: "done",
      summary: "edited 1 file",
      messages: [...asked().messages, { author: "opencode", at: "2026-12-14T11:53:00Z", body: "approved it" }],
    })
    const rows = rowsOf(agentModel([answered]), "t1")
    expect(rows.map((r) => r.key)).toEqual(["t1", "t1#1", "t1#2", "t1#3"])
    expect(rows.at(-1)).toMatchObject({ author: "opencode", body: "approved it" })
    expect(rows.at(-1)!.notes).toContain("✓ done · edited 1 file")
    expect(rows[0]!.notes).not.toContain("done")

    const riffDone = rowsOf(agentModel([asked({ messages: [...asked().messages, { author: "riff", at: "2026-12-14T11:53:00Z", body: "here" }] })]), "t1")
    expect(riffDone.map((r) => r.key)).toEqual(["t1", "t1#1", "t1#2", "t1#3"])
    expect(JSON.stringify(riffDone)).not.toMatch(/thinking|answering/)
  })

  test("a folded thread's one row says where its agent is, and never ◌ local", () => {
    // The panel opens unresolved threads; toggling folds this one.
    const model = agentModel([asked({ state: "working" })], {}, { toggledThreads: new Set(["t1"]) })
    const folded = model.threads.find((t) => t.key === "t1")!
    expect(folded.row).not.toBeNull()
    expect(folded.comments).toEqual([])
    expect(textOf(folded.row!.status ?? [])).toBe(`  ${SPIN} opencode working`)
    expect(JSON.stringify(model)).not.toContain("◌ local")
  })
  test("a PR-level thread is listed first, under a PR header", () => {
    const model = agentModel([
      agentThread("on-line", { messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "line" }] }),
      agentThread("on-pr", { anchor: null, messages: [{ author: "you", at: "2026-12-14T11:59:00Z", body: "pr" }] }),
    ])
    const first = model.threads[0]!
    expect(first.key === "on-pr" || first.comments[0]?.key === "on-pr").toBe(true)
    expect(first.file?.name).toBe("PR")
  })

  test("names itself and says when there is nothing", () => {
    const model = agentModel([])
    expect(model.header.label).toBe("agent threads")
    expect(model.emptyText).toBe("No agent threads yet.")
  })
})

describe("a folded agent thread's row", () => {
  const fold = { toggledThreads: new Set(["t1"]) }
  const rowOf = (thread: AgentThread, view: AgentPanelView = fold) => agentModel([thread], {}, view).threads.find((t) => t.key === "t1")!.row!
  const statusOf = (thread: AgentThread, view: AgentPanelView = fold) => textOf(rowOf(thread, view).status ?? []).trim()

  test("says the anchor and the latest message's first words, not how many there are", () => {
    const row = rowOf(asked())
    expect(row.gutter.trim()).toBe("PR")
    expect(row.author).toBe("")
    expect(row.preview).toBe("/opencode set the status")
    expect(row.replies).toBeNull()
    const onLine = rowOf(agentThread("t1", { anchor: { filename: "src/greet.ts", line: 3, side: "RIGHT" } }))
    expect(onLine.gutter.trim()).toBe(":3")
    expect(onLine.preview).toBe("why t1?")
    expect(onLine.replies).toBeNull()
  })

  test("says nothing of an agent while none has answered", () => {
    expect(rowOf(agentThread("t1")).status).toBeNull()
  })

  test("turns a spinner with who is at work while one is", () => {
    expect(statusOf(asked({ state: "queued" }))).toBe(`${SPIN} opencode queued`)
    expect(statusOf(asked({ state: "working" }))).toBe(`${SPIN} opencode working`)
    expect(statusOf(asked(), { ...fold, streaming: new Map([["t1", ""]]) })).toBe(`${SPIN} riff thinking`)
    expect(statusOf(asked(), { ...fold, streaming: new Map([["t1", "so far"]]) })).toBe(`${SPIN} riff answering`)
    // The pending row is no message: the preview is the stored one's.
    const row = agentModel([asked({ state: "working" })], { width: 50 }, fold).threads.find((t) => t.key === "t1")!.row!
    // Cut short for the spinner's room.
    expect(row.preview).toStartWith("/opencode set the")
    expect(row.preview).toEndWith("…")
  })

  test("says failed once a run failed, and nothing once one is done", () => {
    expect(statusOf(asked())).toBe("")
    const answered = asked({ state: "done", summary: "edited 3 files" })
    const done = { ...answered, messages: [...answered.messages, { author: "opencode" as const, at: "2026-12-14T11:53:00Z", body: "set" }] }
    expect(statusOf(done)).toBe("")
    expect(rowOf(done).preview).toBe("set")
    expect(statusOf(asked({ state: "failed", summary: "no session" }))).toBe("✗ failed")
    expect(statusOf(asked({ state: "failed", summary: "stopped" }))).toBe("✗ stopped")
  })

  test("on the shelf is folded, quiet and resolved", () => {
    const row = rowOf(asked({ resolved: true }), { openShelves: new Set([""]) })
    expect(row.muted).toBe(true)
    expect(statusOf(asked({ resolved: true }), { openShelves: new Set([""]) })).toBe("✓ resolved")
  })

  test("is drawn open again when unfolded, the row's place taken by its messages", () => {
    const open = agentModel([asked()]).threads.find((t) => t.key === "t1")!
    expect(open.row).toBeNull()
    expect(open.comments.length).toBe(3)
  })
})
