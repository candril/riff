import { describe, expect, test } from "bun:test"
import type { OpencodeEvent } from "./transport"
import { createTracker, NOT_STARTED, type ServerEvent } from "./transport-tracker"

const LEAD = "ses_lead"
const DIR = "/repo"

function ev(type: string, data: Record<string, unknown>): ServerEvent {
  return { type, location: { directory: DIR }, data }
}

const created = (id: string, title: string, parentID = LEAD) =>
  ev("session.created", { sessionID: id, parentID, title, location: { directory: DIR } })
const started = (id: string) => ev("session.execution.started", { sessionID: id })
const succeeded = (id: string) => ev("session.execution.succeeded", { sessionID: id })
const delivered = (inboxID: string) => ev("session.inbox.delivered", { sessionID: LEAD, inboxID })
const text = (id: string, msg: string, body: string, ordinal = 0) =>
  ev("session.text.ended", { sessionID: id, assistantMessageID: msg, ordinal, text: body })

function tool(id: string, callId: string, name: string, input: Record<string, unknown>, metadata: Record<string, unknown> = {}) {
  return [
    ev("session.tool.input.started", { sessionID: id, assistantMessageID: "m", id: callId, name }),
    ev("session.tool.called", { sessionID: id, assistantMessageID: "m", id: callId, input, executed: true }),
    ev("session.tool.success", { sessionID: id, assistantMessageID: "m", id: callId, content: [], metadata, executed: true }),
  ]
}

function run(tracker: ReturnType<typeof createTracker>, events: ServerEvent[]): OpencodeEvent[] {
  return events.flatMap((e) => tracker.apply(e))
}

describe("matching children to threads", () => {
  test("a child of the lead whose title names the thread follows it", () => {
    const t = createTracker(LEAD)
    expect(t.sent("thr-1", "in1")).toEqual([{ kind: "queued", threadId: "thr-1" }])
    expect(run(t, [created("ses_c", "riff thread thr-1: fix null check"), started("ses_c")])).toEqual([
      { kind: "working", threadId: "thr-1" },
    ])
    expect(t.childOf("thr-1")).toBe("ses_c")
  })

  test("a title naming a longer id does not match", () => {
    const t = createTracker(LEAD)
    t.sent("t1", null)
    expect(run(t, [created("ses_c", "thread t12"), started("ses_c")])).toEqual([])
    expect(t.childOf("t1")).toBeNull()
  })

  test("a child renamed to name the thread is matched then", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    expect(run(t, [created("ses_c", "New session"), started("ses_c")])).toEqual([])
    expect(run(t, [ev("session.renamed", { sessionID: "ses_c", title: "thr-1 explore" })])).toEqual([
      { kind: "working", threadId: "thr-1" },
    ])
  })

  test("a child of another session is ignored, even with the thread in its title", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    expect(run(t, [created("ses_x", "thr-1", "ses_other_lead"), started("ses_x"), succeeded("ses_x")])).toEqual([])
  })

  test("each invite of one thread gets a child of its own, and each ends the thread done", () => {
    const t = createTracker(LEAD)
    const thread = "5296c552-b3b2-45e5-84e5-ada9876c6e86"
    const children = [`riff thread ${thread}`, `riff thread ${thread} approve`, `riff thread ${thread} set approved`]
    children.forEach((title, i) => {
      const child = `ses_c${i}`
      expect(t.sent(thread, `in${i}`)).toEqual([{ kind: "queued", threadId: thread }])
      const events = run(t, [delivered(`in${i}`), created(child, title), started(child), text(child, `m${i}`, `answer ${i}`), succeeded(child)])
      expect(events.map((e) => e.kind)).toEqual(["working", "result", "done"])
      // The lead going idle after it fails nothing: the subagent already took the thread.
      expect(run(t, [ev("session.idle", { sessionID: LEAD })])).toEqual([])
    })
  })

  test("a child titled with the uuid's first eight characters takes the thread, and the lead's turn defers nothing", () => {
    // As Dg.GalaxusAbos#1827's lead did: riff sent the whole uuid, the lead titled its subagent `riff 5836ca3b`.
    const t = createTracker(LEAD)
    const thread = "5836ca3b-d5ab-4a06-a9b6-0d71edea6ae2"
    t.sent(thread, "in1")
    const events = run(t, [
      delivered("in1"),
      ev("session.execution.started", { sessionID: LEAD }),
      created("ses_c", "riff 5836ca3b"),
      started("ses_c"),
      text(LEAD, "m0", "A subagent is removing the comment for riff thread 5836ca3b."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([{ kind: "working", threadId: thread }])
    expect(t.childOf(thread)).toBe("ses_c")
  })

  test("follow ties a thread from before a restart to a child already there", () => {
    const t = createTracker(LEAD)
    run(t, [created("ses_c", "thr-9"), started("ses_c")])
    expect(t.follow("thr-9")).toEqual([{ kind: "working", threadId: "thr-9" }])
  })
})

describe("state from busy and idle", () => {
  test("queued, working, then a result and done", () => {
    const t = createTracker(LEAD)
    const events = [
      ...t.sent("thr-1", "in1"),
      ...run(t, [
        delivered("in1"),
        ev("session.execution.started", { sessionID: LEAD }),
        created("ses_c", "thr-1"),
        succeeded(LEAD),
        started("ses_c"),
        text("ses_c", "m1", "Looking at it."),
        text("ses_c", "m2", "Fixed the null check."),
        text("ses_c", "m2", "Want me to push?", 1),
        succeeded("ses_c"),
        ev("session.idle", { sessionID: "ses_c" }),
      ]),
    ]
    expect(events).toEqual([
      { kind: "queued", threadId: "thr-1" },
      { kind: "working", threadId: "thr-1" },
      {
        kind: "result",
        threadId: "thr-1",
        text: "Fixed the null check.\n\nWant me to push?",
        summary: "no edits",
        offersPush: false,
      },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a failed run is failed with the server's message", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    const events = run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ev("session.execution.failed", { sessionID: "ses_c", error: { type: "api", message: "rate limited" } }),
    ])
    expect(events.at(-1)).toEqual({ kind: "failed", threadId: "thr-1", reason: "rate limited" })
  })

  test("an interrupted run is failed with the reason", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    const events = run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ev("session.execution.interrupted", { sessionID: "ses_c", reason: "user" }),
    ])
    expect(events.at(-1)).toEqual({ kind: "failed", threadId: "thr-1", reason: "interrupted (user)" })
  })

  test("idle stands in for a missed end, once", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    const events = run(t, [created("ses_c", "thr-1"), started("ses_c"), ev("session.idle", { sessionID: "ses_c" })])
    expect(events.map((e) => e.kind)).toEqual(["working", "result", "done"])
    expect(run(t, [ev("session.idle", { sessionID: "ses_c" })])).toEqual([])
  })
})

describe("a child that never appears", () => {
  const leadStarted = ev("session.execution.started", { sessionID: LEAD })

  test("the lead ending its turn without one defers the thread, with the turn's last text", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [leadStarted, delivered("in1")])).toEqual([])
    const events = run(t, [
      text(LEAD, "m1", "Looking."),
      text(LEAD, "m2", "Riff thread thr-1 is queued behind aa92bdc2, because both edit the same commit."),
      succeeded(LEAD),
      ev("session.idle", { sessionID: LEAD }),
    ])
    expect(events).toEqual([
      { kind: "deferred", threadId: "thr-1", text: "Riff thread thr-1 is queued behind aa92bdc2, because both edit the same commit." },
    ])
  })

  test("a deferred thread is taken by the subagent that starts for it later, and ends done", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    run(t, [leadStarted, delivered("in1"), text(LEAD, "m1", "Queued."), succeeded(LEAD)])
    // Later turns of the lead about other things leave it waiting.
    expect(run(t, [leadStarted, text(LEAD, "m2", "Other work."), succeeded(LEAD)])).toEqual([])
    const events = run(t, [leadStarted, created("ses_c", "riff thread thr-1: fix"), started("ses_c"), text("ses_c", "m3", "Fixed."), succeeded("ses_c")])
    expect(events.map((e) => e.kind)).toEqual(["working", "result", "done"])
  })

  test("a lead that replied to the thread itself is not mirrored again", () => {
    const t = createTracker(LEAD)
    t.sent("245f5466-aaaa", "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      ...tool(LEAD, "r", "shell", { command: 'riff threads reply 245f5466 "Queued behind aa92bdc2."' }, { exit: 0 }),
      text(LEAD, "m1", "Replied in the thread."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([{ kind: "deferred", threadId: "245f5466-aaaa", text: "" }])
  })

  test("a turn the prompt was queued into mirrors nothing of the turn's other work", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      leadStarted,
      delivered("user-1"),
      text(LEAD, "m1", "Pushing T61 for r4933853421."),
      delivered("in1"),
      ...tool(LEAD, "s", "subagent", { description: "drop the always-has-a-value part" }),
      text(LEAD, "m2", "A subagent is on it."),
      delivered("background-result"),
      text(LEAD, "m3", "The push is T61; after it I'll resolve r4933853421. T62 is a small point."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([{ kind: "deferred", threadId: "thr-1", text: "" }])
  })

  test("the reply to riff's prompt is mirrored when it starts no subagent, not what follows it", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      text(LEAD, "m1", "thr-1 waits for aa92bdc2: both edit the same commit."),
      delivered("deck"),
      text(LEAD, "m2", "T59 is answered."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([{ kind: "deferred", threadId: "thr-1", text: "thr-1 waits for aa92bdc2: both edit the same commit." }])
  })

  test("a queued prompt answered in a later turn gets that answer only", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [leadStarted, delivered("user-1"), text(LEAD, "m1", "Other work, done."), succeeded(LEAD)])).toEqual([])
    const events = run(t, [leadStarted, delivered("in1"), text(LEAD, "m2", "thr-1 is queued behind the push."), succeeded(LEAD)])
    expect(events).toEqual([{ kind: "deferred", threadId: "thr-1", text: "thr-1 is queued behind the push." }])
  })

  test("the lead going idle before the prompt reached it does not defer the thread", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [succeeded(LEAD)])).toEqual([])
    expect(run(t, [leadStarted, delivered("in1"), succeeded(LEAD)])).toEqual([{ kind: "deferred", threadId: "thr-1", text: "" }])
  })

  test("archiving or deleting the session fails what waits on it", () => {
    for (const [type, reason] of [
      ["session.archived", "the opencode session was archived"],
      ["session.deleted", "the opencode session was deleted"],
    ] as const) {
      const t = createTracker(LEAD)
      t.sent("thr-1", "in1")
      run(t, [leadStarted, delivered("in1"), succeeded(LEAD)])
      t.follow("thr-2")
      expect(run(t, [ev(type, { sessionID: "ses_other" })])).toEqual([])
      expect(run(t, [ev(type, { sessionID: LEAD })])).toEqual([
        { kind: "failed", threadId: "thr-1", reason },
        { kind: "failed", threadId: "thr-2", reason },
      ])
    }
  })

  test("a thread followed after a restart waits for its subagent", () => {
    const t = createTracker(LEAD)
    expect(t.follow("thr-1")).toEqual([])
    expect(run(t, [leadStarted, succeeded(LEAD)])).toEqual([])
    expect(run(t, [created("ses_c", "thr-1"), started("ses_c")])).toEqual([{ kind: "working", threadId: "thr-1" }])
    expect(run(t, [ev("session.archived", { sessionID: LEAD })])).toEqual([])
  })

  test("delivery seen before the send returned still counts", () => {
    const t = createTracker(LEAD)
    run(t, [delivered("in1")])
    t.sent("thr-1", "in1")
    expect(run(t, [succeeded(LEAD)])).toEqual([{ kind: "deferred", threadId: "thr-1", text: "" }])
  })

  test("a lead failure fails the waiting thread with its reason", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      delivered("in1"),
      ev("session.execution.failed", { sessionID: LEAD, error: { type: "x", message: "boom" } }),
    ])
    expect(events).toEqual([
      { kind: "failed", threadId: "thr-1", reason: "opencode failed before starting a subagent: boom" },
    ])
  })

  test("a lead from another session going idle changes nothing", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    run(t, [delivered("in1")])
    expect(run(t, [succeeded("ses_other")])).toEqual([])
  })

  test("drop fails a thread nothing runs for", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    expect(t.drop("thr-1")).toEqual([{ kind: "failed", threadId: "thr-1", reason: NOT_STARTED }])
    expect(t.drop("thr-1")).toEqual([])
  })
})

describe("the result's summary", () => {
  test("counts each file edited once, relative to the session's directory", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    const events = run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ...tool("ses_c", "a", "edit", { path: "src/a.ts" }, { files: [{ file: "src/a.ts", patch: "" }] }),
      ...tool("ses_c", "b", "write", { path: `${DIR}/src/b.ts`, content: "x" }, { truncated: false }),
      ...tool("ses_c", "c", "edit", { path: `${DIR}/src/a.ts` }, { files: [{ file: "src/a.ts" }] }),
      ...tool("ses_c", "d", "write", { path: "src/c.ts" }),
      ...tool("ses_c", "e", "shell", { command: "bun test" }, { exit: 0 }),
      text("ses_c", "m", "Fixed it. Shall I push?"),
      succeeded("ses_c"),
    ])
    expect(events.find((e) => e.kind === "result")).toEqual({
      kind: "result",
      threadId: "thr-1",
      text: "Fixed it. Shall I push?",
      summary: "edited 3 files",
      offersPush: true,
    })
  })

  test("a failed edit is not counted", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    const events = run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ev("session.tool.input.started", { sessionID: "ses_c", id: "x", name: "edit" }),
      ev("session.tool.called", { sessionID: "ses_c", id: "x", input: { path: "src/a.ts" } }),
      ev("session.tool.failed", { sessionID: "ses_c", id: "x" }),
      succeeded("ses_c"),
    ])
    expect(events.find((e) => e.kind === "result")).toMatchObject({ summary: "no edits" })
  })

  test("a second run for the thread counts only its own edits", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ...tool("ses_c", "a", "edit", { path: "src/a.ts" }),
      succeeded("ses_c"),
    ])
    const second = run(t, [started("ses_c"), ...tool("ses_c", "b", "edit", { path: "src/b.ts" }), ...tool("ses_c", "c", "edit", { path: "src/c.ts" }), succeeded("ses_c")])
    expect(second.find((e) => e.kind === "result")).toMatchObject({ summary: "edited 2 files" })
  })
})

describe("pushed", () => {
  test("a successful push in the lead or a child is reported", () => {
    const t = createTracker(LEAD)
    expect(run(t, tool(LEAD, "p", "shell", { command: "jj git push -b fix" }, { exit: 0 }))).toEqual([{ kind: "pushed" }])
    t.sent("thr-1", null)
    const events = run(t, [
      created("ses_c", "thr-1"),
      started("ses_c"),
      ...tool("ses_c", "e", "edit", { path: "a.ts" }),
      ...tool("ses_c", "q", "shell", { command: "cd /repo && git push origin fix" }, { exit: 0 }),
      text("ses_c", "m", "Fixed and pushed."),
      succeeded("ses_c"),
    ])
    expect(events).toContainEqual({ kind: "pushed" })
    expect(events.find((e) => e.kind === "result")).toMatchObject({
      summary: "edited 1 file, pushed",
      offersPush: false,
    })
  })

  test("a failed push, a dry run, or a push in another session is not", () => {
    const t = createTracker(LEAD)
    expect(run(t, tool(LEAD, "p", "shell", { command: "git push" }, { exit: 1 }))).toEqual([])
    expect(run(t, tool(LEAD, "q", "shell", { command: "git push --dry-run" }, { exit: 0 }))).toEqual([])
    expect(run(t, tool("ses_other", "r", "shell", { command: "git push" }, { exit: 0 }))).toEqual([])
  })
})

describe("reconcile after a reconnect", () => {
  test("binds listed children and marks running ones working", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1")
    const { events, missed } = t.reconcile(
      [
        { id: "ses_c", parentID: LEAD, title: "thr-1 fix" },
        { id: "ses_x", parentID: "ses_other", title: "thr-1" },
      ],
      new Set(["ses_c"])
    )
    expect(events).toEqual([{ kind: "working", threadId: "thr-1" }])
    expect(missed).toEqual([])
  })

  test("a run that ended unseen is reported missed and finished from what was fetched", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    run(t, [created("ses_c", "thr-1"), started("ses_c")])
    const { missed } = t.reconcile([{ id: "ses_c", parentID: LEAD, title: "thr-1", outcome: "succeeded" }], new Set())
    expect(missed).toEqual([{ childId: "ses_c", outcome: "succeeded" }])
    expect(t.finishMissed("ses_c", "succeeded", "Done.", 2)).toEqual([
      { kind: "result", threadId: "thr-1", text: "Done.", summary: "edited 2 files", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })
})
