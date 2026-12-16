import { describe, expect, test } from "bun:test"
import type { OpencodeEvent } from "./transport"
import { STOPPED } from "../../features/agent-threads/types"
import { createTracker, NO_ANSWER, NOT_STARTED, type LeadMessage, type ServerEvent } from "./transport-tracker"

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

describe("the lead's turn", () => {
  const leadStarted = ev("session.execution.started", { sessionID: LEAD })

  test("a turn that ends with text and no subagent answers the thread with its last message", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [leadStarted, delivered("in1")])).toEqual([{ kind: "working", threadId: "thr-1" }])
    const events = run(t, [
      text(LEAD, "m1", "Looking."),
      text(LEAD, "m2", "thr-1 waits for aa92bdc2, because both edit the same commit."),
      succeeded(LEAD),
      ev("session.idle", { sessionID: LEAD }),
    ])
    expect(events).toEqual([
      { kind: "result", threadId: "thr-1", text: "thr-1 waits for aa92bdc2, because both edit the same commit.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a subagent the lead started that shows up after its turn ended takes the thread", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      ...tool(LEAD, "s", "subagent", { description: "fix it", prompt: "remove the comment" }),
      text(LEAD, "m1", "A subagent is on it."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([{ kind: "working", threadId: "thr-1" }])
    const later = run(t, [created("ses_c", "Riff: fix it"), started("ses_c"), text("ses_c", "m2", "Fixed."), succeeded("ses_c")])
    expect(later.map((e) => e.kind)).toEqual(["result", "done"])
    expect(t.childOf("thr-1")).toBe("ses_c")
  })

  test("a lead that replied in the thread itself ends it done, and its turn's text is not posted", () => {
    const t = createTracker(LEAD)
    t.sent("245f5466-aaaa", "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      ...tool(LEAD, "r", "shell", { command: 'riff threads reply 245f5466 "Queued behind aa92bdc2."' }, { exit: 0 }),
      text(LEAD, "m1", "Replied in the thread."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([
      { kind: "working", threadId: "245f5466-aaaa" },
      { kind: "done", threadId: "245f5466-aaaa" },
    ])
  })

  test("a failed `riff threads reply` ends nothing", () => {
    const t = createTracker(LEAD)
    t.sent("245f5466-aaaa", "in1")
    const events = run(t, [
      delivered("in1"),
      ...tool(LEAD, "r", "shell", { command: "riff threads reply 245f5466 x" }, { exit: 1 }),
    ])
    expect(events).toEqual([{ kind: "working", threadId: "245f5466-aaaa" }])
  })

  test("a turn the prompt was queued into posts nothing of the turn's other work", () => {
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
    expect(events).toEqual([{ kind: "working", threadId: "thr-1" }])
  })

  test("the reply to riff's prompt is posted when it starts no subagent, not what follows it", () => {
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
    expect(events).toEqual([
      { kind: "working", threadId: "thr-1" },
      { kind: "result", threadId: "thr-1", text: "thr-1 waits for aa92bdc2: both edit the same commit.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a queued prompt stays queued through other turns, and is working once a turn takes it", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [leadStarted, delivered("user-1"), text(LEAD, "m1", "Other work, done."), succeeded(LEAD)])).toEqual([])
    expect(t.waiting("thr-1")).toBe(true)
    expect(t.queuedInbox("thr-1")).toBe("in1")
    const events = run(t, [leadStarted, delivered("in1"), text(LEAD, "m2", "thr-1 is queued behind the push."), succeeded(LEAD)])
    expect(events).toEqual([
      { kind: "working", threadId: "thr-1" },
      { kind: "result", threadId: "thr-1", text: "thr-1 is queued behind the push.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
    expect(t.waiting("thr-1")).toBe(false)
  })

  test("a turn that takes the prompt and ends saying nothing fails it with no answer", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(run(t, [succeeded(LEAD)])).toEqual([])
    expect(run(t, [leadStarted, delivered("in1"), succeeded(LEAD)])).toEqual([
      { kind: "working", threadId: "thr-1" },
      { kind: "failed", threadId: "thr-1", reason: NO_ANSWER },
    ])
  })

  test("archiving or deleting the session fails what waits on it", () => {
    for (const [type, reason] of [
      ["session.archived", "the opencode session was archived"],
      ["session.deleted", "the opencode session was deleted"],
    ] as const) {
      const t = createTracker(LEAD)
      t.sent("thr-1", "in1")
      t.sent("thr-2", "in2")
      run(t, [leadStarted, delivered("in2")])
      expect(run(t, [ev(type, { sessionID: "ses_other" })])).toEqual([])
      expect(run(t, [ev(type, { sessionID: LEAD })])).toEqual([
        { kind: "failed", threadId: "thr-1", reason },
        { kind: "failed", threadId: "thr-2", reason },
      ])
    }
  })

  test("a thread followed after a restart is taken by its subagent", () => {
    const t = createTracker(LEAD)
    expect(t.follow("thr-1")).toEqual([])
    expect(t.recovering()).toEqual(["thr-1"])
    expect(run(t, [leadStarted, succeeded(LEAD)])).toEqual([])
    expect(run(t, [created("ses_c", "thr-1"), started("ses_c")])).toEqual([{ kind: "working", threadId: "thr-1" }])
    expect(t.recovering()).toEqual([])
    expect(run(t, [ev("session.archived", { sessionID: LEAD })])).toEqual([])
  })

  test("delivery seen before the send returned still counts", () => {
    const t = createTracker(LEAD)
    run(t, [delivered("in1")])
    expect(t.sent("thr-1", "in1")).toEqual([{ kind: "working", threadId: "thr-1" }])
    expect(run(t, [succeeded(LEAD)])).toEqual([{ kind: "failed", threadId: "thr-1", reason: NO_ANSWER }])
  })

  test("a lead failure fails the waiting thread with its reason", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      delivered("in1"),
      ev("session.execution.failed", { sessionID: LEAD, error: { type: "x", message: "boom" } }),
    ])
    expect(events).toEqual([
      { kind: "working", threadId: "thr-1" },
      { kind: "failed", threadId: "thr-1", reason: "opencode failed before starting a subagent: boom" },
    ])
  })

  test("a lead from another session going idle changes nothing", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    run(t, [delivered("in1")])
    expect(run(t, [succeeded("ses_other")])).toEqual([])
  })

  test("drop fails the thread every time, with the reason given", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    expect(t.drop("thr-1", NOT_STARTED)).toEqual([{ kind: "failed", threadId: "thr-1", reason: NOT_STARTED }])
    expect(t.drop("thr-1")).toEqual([{ kind: "failed", threadId: "thr-1", reason: STOPPED }])
    expect(t.waiting("thr-1")).toBe(false)
  })

  test("drop lets go of the thread's child: its end posts nothing to it", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", null)
    run(t, [created("ses_c", "thr-1"), started("ses_c")])
    expect(t.running("thr-1")).toBe(true)
    t.drop("thr-1")
    expect(t.running("thr-1")).toBe(false)
    expect(run(t, [text("ses_c", "m", "Done."), succeeded("ses_c")])).toEqual([])
  })
})

describe("subagents tied to a thread without its id in the title", () => {
  const leadStarted = ev("session.execution.started", { sessionID: LEAD })
  const toolStarted = (id: string, callId: string, name: string) =>
    ev("session.tool.input.started", { sessionID: id, assistantMessageID: "m", id: callId, name })
  const toolCalled = (id: string, callId: string, input: Record<string, unknown>) =>
    ev("session.tool.called", { sessionID: id, assistantMessageID: "m", id: callId, input, executed: true })
  const toolDone = (id: string, callId: string, metadata: Record<string, unknown> = {}) =>
    ev("session.tool.success", { sessionID: id, assistantMessageID: "m", id: callId, content: [], metadata, executed: true })

  test("the child the lead starts in its answer to riff's prompt takes the thread (c0aa6bdd)", () => {
    const t = createTracker(LEAD)
    const thread = "c0aa6bdd-1111-2222-3333-444455556666"
    t.sent(thread, "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      toolStarted(LEAD, "s", "subagent"),
      toolCalled(LEAD, "s", { description: "remove state comment", prompt: "Remove the comment in InternetContractState.cs:3" }),
      created("ses_c", "Riff: remove state comment"),
      started("ses_c"),
      text("ses_c", "m1", "I removed the comment in change wpupvypy."),
      succeeded("ses_c"),
      toolDone(LEAD, "s", { sessionID: "ses_c" }),
      text(LEAD, "m2", "Done, see the thread."),
      succeeded(LEAD),
    ])
    expect(events).toEqual([
      { kind: "working", threadId: thread },
      { kind: "result", threadId: thread, text: "I removed the comment in change wpupvypy.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: thread },
    ])
    expect(t.childOf(thread)).toBe("ses_c")
  })

  test("a child seen before its call is tied by the tool's sessionID", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    const events = run(t, [
      leadStarted,
      delivered("in1"),
      toolStarted(LEAD, "s", "subagent"),
      created("ses_c", "background work"),
      toolCalled(LEAD, "s", { description: "background work" }),
      toolDone(LEAD, "s", { sessionID: "ses_c" }),
      succeeded(LEAD),
      started("ses_c"),
      text("ses_c", "m", "Answered."),
      succeeded("ses_c"),
    ])
    expect(events.map((e) => e.kind)).toEqual(["working", "result", "done"])
    expect(t.childOf("thr-1")).toBe("ses_c")
  })

  test("a call whose brief names a thread hands it that thread too", () => {
    const t = createTracker(LEAD)
    t.sent("aaaa1111-x", "in1")
    t.sent("bbbb2222-y", "in2")
    run(t, [leadStarted, delivered("in1"), text(LEAD, "m0", "Later."), delivered("in2")])
    const events = run(t, [
      toolStarted(LEAD, "s", "subagent"),
      toolCalled(LEAD, "s", { description: "both", prompt: "Answer riff threads aaaa1111 and bbbb2222." }),
      created("ses_c", "two threads"),
      started("ses_c"),
      text("ses_c", "m1", "Both answered."),
      succeeded("ses_c"),
      toolDone(LEAD, "s", { sessionID: "ses_c" }),
      succeeded(LEAD),
    ])
    expect(events).toEqual([
      { kind: "result", threadId: "bbbb2222-y", text: "Both answered.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "bbbb2222-y" },
      { kind: "result", threadId: "aaaa1111-x", text: "Both answered.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "aaaa1111-x" },
    ])
    expect(t.childOf("aaaa1111-x")).toBe("ses_c")
  })

  test("a continued child takes the thread, and its `riff threads reply` ends it done (a0c506ef)", () => {
    const t = createTracker(LEAD)
    const first = "af011ad6-0000-1111-2222-333344445555"
    const second = "a0c506ef-0000-1111-2222-333344445555"
    t.sent(first, "in1")
    run(t, [
      leadStarted,
      delivered("in1"),
      toolStarted(LEAD, "s1", "subagent"),
      toolCalled(LEAD, "s1", { description: "state policy placement" }),
      created("ses_c", "Riff: state policy placement"),
      started("ses_c"),
      text("ses_c", "m1", "Moved GetState."),
      succeeded("ses_c"),
      toolDone(LEAD, "s1", { sessionID: "ses_c" }),
      succeeded(LEAD),
    ])
    t.sent(second, "in2")
    const events = run(t, [
      leadStarted,
      delivered("in2"),
      toolStarted(LEAD, "s2", "subagent"),
      toolCalled(LEAD, "s2", { description: "intermediate state", sessionID: "ses_c" }),
      started("ses_c"),
      ...tool("ses_c", "r", "shell", { command: `riff threads reply a0c506ef "No. Dropped it. Want me to push?"` }, { exit: 0 }),
      text("ses_c", "m2", "Replied in the thread."),
      succeeded("ses_c"),
      toolDone(LEAD, "s2", { sessionID: "ses_c" }),
      succeeded(LEAD),
    ])
    expect(events).toEqual([
      { kind: "working", threadId: second },
      { kind: "done", threadId: second },
    ])
    expect(t.childOf(second)).toBe("ses_c")
  })

  test("a child running for one thread and continued for another answers both", () => {
    const t = createTracker(LEAD)
    t.sent("aaaa1111-x", "in1")
    run(t, [
      leadStarted,
      delivered("in1"),
      toolStarted(LEAD, "s1", "subagent"),
      toolCalled(LEAD, "s1", { description: "first" }),
      created("ses_c", "first"),
      started("ses_c"),
    ])
    t.sent("bbbb2222-y", "in2")
    const events = run(t, [
      delivered("in2"),
      toolStarted(LEAD, "s2", "subagent"),
      toolCalled(LEAD, "s2", { description: "second", sessionID: "ses_c" }),
      text("ses_c", "m1", "Both done."),
      succeeded("ses_c"),
    ])
    expect(events.map((e) => [e.kind, "threadId" in e ? e.threadId : ""])).toEqual([
      ["working", "bbbb2222-y"],
      ["result", "aaaa1111-x"],
      ["done", "aaaa1111-x"],
      ["result", "bbbb2222-y"],
      ["done", "bbbb2222-y"],
    ])
  })

  test("a later run of a handed child no longer speaks for the thread", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    run(t, [
      leadStarted,
      delivered("in1"),
      ...tool(LEAD, "s", "subagent", { description: "x" }, { sessionID: "ses_c" }),
      started("ses_c"),
      succeeded("ses_c"),
    ])
    expect(run(t, [started("ses_c"), text("ses_c", "m", "Other."), succeeded("ses_c")])).toEqual([])
  })
})

describe("recover on load", () => {
  const user = (threadId: string, created: number): LeadMessage => ({
    type: "user",
    time: { created },
    metadata: { riffThreadId: threadId },
  })
  const said = (body: string, created: number): LeadMessage => ({ type: "assistant", time: { created }, content: [{ type: "text", text: body }] })
  const idle = (created: number): LeadMessage => ({ type: "idle", time: { created } })

  test("a thread whose last message is opencode's is done at once", () => {
    const t = createTracker(LEAD)
    expect(t.follow("thr-1", { answered: true })).toEqual([{ kind: "done", threadId: "thr-1" }])
    expect(t.recovering()).toEqual([])
  })

  test("recovery reads back to riff's oldest prompt among the threads it recovers", () => {
    const t = createTracker(LEAD)
    expect(t.recoverSince()).toBeUndefined()
    t.follow("thr-1", { since: 300 })
    t.follow("thr-2", { since: 100 })
    t.follow("thr-3")
    expect(t.recoverSince()).toBe(100)
  })

  test("a thread sent through this tracker is not put back to recovery by a later follow", () => {
    const t = createTracker(LEAD)
    t.sent("thr-1", "in1")
    expect(t.follow("thr-1", { since: 100 })).toEqual([])
    expect(t.recovering()).toEqual([])
    expect(t.queuedInbox("thr-1")).toBe("in1")
  })

  test("a titled child that finished after riff's prompt is fetched and ends the thread", () => {
    const t = createTracker(LEAD)
    expect(t.follow("thr-1", { since: 100 })).toEqual([])
    const listed = [{ id: "ses_c", parentID: LEAD, title: "riff thr-1", outcome: "succeeded" as const, time: { created: 200 } }]
    expect(t.reconcile(listed, new Set())).toEqual({ events: [], missed: [] })
    const { events, missed } = t.recover([user("thr-1", 150), said("Started a subagent.", 160), idle(170)], listed, new Set(), "[]")
    expect(events).toEqual([])
    expect(missed).toEqual([{ childId: "ses_c", outcome: "succeeded", threads: ["thr-1"] }])
    expect(t.finishMissed("ses_c", "succeeded", "Fixed.", 1, ["thr-1"])).toEqual([
      { kind: "result", threadId: "thr-1", text: "Fixed.", summary: "edited 1 file", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a titled child from an earlier round does not answer the latest prompt", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1", { since: 300 })
    const listed = [{ id: "ses_c", parentID: LEAD, title: "riff thr-1", outcome: "succeeded" as const, time: { created: 200 } }]
    t.reconcile(listed, new Set())
    const { events, missed } = t.recover([user("thr-1", 310), said("Nothing to do.", 320), idle(330)], listed, new Set(), "[]")
    expect(missed).toEqual([])
    expect(events).toEqual([
      { kind: "result", threadId: "thr-1", text: "Nothing to do.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a subagent the turn started that still runs keeps the thread working", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1", { since: 100 })
    const call: LeadMessage = {
      type: "assistant",
      time: { created: 160 },
      content: [{ type: "tool", name: "subagent", state: { input: { description: "x" }, metadata: { sessionID: "ses_c" } } }],
    }
    const listed = [{ id: "ses_c", parentID: LEAD, title: "Riff: x" }]
    t.reconcile(listed, new Set(["ses_c"]))
    const { events } = t.recover([user("thr-1", 150), call], listed, new Set(["ses_c"]), "[]")
    expect(events).toEqual([{ kind: "working", threadId: "thr-1" }])
    expect(run(t, [text("ses_c", "m", "Done."), succeeded("ses_c")]).map((e) => e.kind)).toEqual(["result", "done"])
  })

  test("a `riff threads reply` in the turn ends the thread done", () => {
    const t = createTracker(LEAD)
    t.follow("245f5466-aaaa", { since: 100 })
    const reply: LeadMessage = {
      type: "assistant",
      time: { created: 160 },
      content: [{ type: "tool", name: "shell", state: { input: { command: "riff threads reply 245f5466 ok" }, metadata: { exit: 0 } } }],
    }
    expect(t.recover([user("245f5466-aaaa", 150), reply], [], new Set(), "[]").events).toEqual([
      { kind: "done", threadId: "245f5466-aaaa" },
    ])
  })

  test("a turn that ended with text answers the thread; one that ended silent fails it", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1", { since: 100 })
    t.follow("thr-2", { since: 100 })
    const messages = [user("thr-1", 150), said("The answer.", 160), idle(170), user("thr-2", 180), idle(190)]
    expect(t.recover(messages, [], new Set(), "[]").events).toEqual([
      { kind: "result", threadId: "thr-1", text: "The answer.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
      { kind: "failed", threadId: "thr-2", reason: NO_ANSWER },
    ])
  })

  test("a turn still running is working, and its end settles the thread", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1", { since: 100 })
    expect(t.recover([user("thr-1", 150), said("Looking.", 160)], [], new Set([LEAD]), "[]").events).toEqual([
      { kind: "working", threadId: "thr-1" },
    ])
    expect(run(t, [succeeded(LEAD)])).toEqual([
      { kind: "result", threadId: "thr-1", text: "Looking.", summary: "no edits", offersPush: false },
      { kind: "done", threadId: "thr-1" },
    ])
  })

  test("a prompt still in the inbox is queued", () => {
    const t = createTracker(LEAD)
    t.follow("thr-1", { since: 100 })
    const inbox = JSON.stringify([{ id: "in9", metadata: { riffThreadId: "thr-1" } }])
    expect(t.recover([said("Other work.", 50)], [], new Set([LEAD]), inbox).events).toEqual([{ kind: "queued", threadId: "thr-1" }])
  })

  test("a prompt opencode has no record of fails the thread, unless the messages read do not reach back to it", () => {
    const reached = createTracker(LEAD)
    reached.follow("thr-1", { since: 100 })
    expect(reached.recover([said("Older.", 50), said("Newer.", 200)], [], new Set(), "[]").events).toEqual([
      { kind: "failed", threadId: "thr-1", reason: "opencode has no record of riff's prompt" },
    ])
    const short = createTracker(LEAD)
    short.follow("thr-1", { since: 100 })
    expect(short.recover([said("Newer.", 200)], [], new Set(), "[]").events).toEqual([])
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
