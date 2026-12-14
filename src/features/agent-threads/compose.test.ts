import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import { setAgentThreadResolved, sendAgentMessage, type AgentThreadDispatch } from "./compose"
import { createAgentThreadsState } from "./state"
import type { AgentThreadAnchor } from "./types"

const SOURCE = "gh:owner/repo#7"
const anchor: AgentThreadAnchor = { filename: "src/a.ts", line: 12, startLine: 10, side: "RIGHT", anchorHash: "abc123" }
const now = () => new Date("2026-12-14T10:00:00.000Z")

const roots: string[] = []
/** The thread files under a home of each test's own, handed in rather than set on HOME. */
let files: ReturnType<typeof threadFiles>
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "riff-agent-compose-"))
  roots.push(root)
  files = threadFiles(root)
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

/** A dispatch that records who was asked, and what the store held at that moment. */
function recording() {
  const calls: Array<{ to: "riff" | "opencode"; thread: StoredAgentThread; stored: StoredAgentThread[] }> = []
  const record = (to: "riff" | "opencode") => async (thread: StoredAgentThread) => {
    calls.push({ to, thread, stored: await files.loadAgentThreads(SOURCE) })
  }
  const dispatch: AgentThreadDispatch = { toRiff: record("riff"), toOpencode: record("opencode") }
  return { calls, dispatch }
}

function deps(dispatch: AgentThreadDispatch, linked: string | null = null) {
  const agentThreads = createAgentThreadsState()
  agentThreads.setLinkedSession(linked)
  return { source: SOURCE, agentThreads, dispatch, now, writer: files }
}

describe("sendAgentMessage", () => {
  test("a new thread is on disk, with its message, before riff's agent is asked", async () => {
    const { calls, dispatch } = recording()
    const sent = await sendAgentMessage(deps(dispatch), { kind: "new", anchor }, "  why a Map?  ")
    expect(calls).toHaveLength(1)
    expect(calls[0]!.to).toBe("riff")
    expect(calls[0]!.stored).toEqual([sent!])
    expect(calls[0]!.thread.anchor).toEqual(anchor)
    expect(calls[0]!.thread.messages).toEqual([{ author: "you", at: "2026-12-14T10:00:00.000Z", body: "why a Map?", file: expect.any(String) }])
  })

  test("a reply is appended before it is dispatched, and the thread handed on holds the whole conversation", async () => {
    await files.createThread(SOURCE, {
      id: "t1",
      anchor,
      message: { author: "you", at: "2026-12-14T09:00:00.000Z", body: "why?" },
    })
    const { calls, dispatch } = recording()
    await sendAgentMessage(deps(dispatch, "ses_1"), { kind: "reply", threadId: "t1" }, "/opencode fix it")
    expect(calls.map((c) => c.to)).toEqual(["opencode"])
    const bodies = ["why?", "/opencode fix it"]
    expect(calls[0]!.thread.messages.map((m) => m.body)).toEqual(bodies)
    expect(calls[0]!.stored[0]!.messages.map((m) => m.body)).toEqual(bodies)
  })

  test("/opencode with no linked session goes to riff's agent, and is still stored", async () => {
    const { calls, dispatch } = recording()
    await sendAgentMessage(deps(dispatch), { kind: "new", anchor }, "/opencode fix it")
    expect(calls.map((c) => c.to)).toEqual(["riff"])
    expect(calls[0]!.stored[0]!.messages[0]!.body).toBe("/opencode fix it")
  })

  test("a thread on the PR as a whole is stored without an anchor and loads back", async () => {
    const { calls, dispatch } = recording()
    const sent = await sendAgentMessage(deps(dispatch), { kind: "new", anchor: null }, "summarise the PR")
    expect(sent!.anchor).toBeNull()
    const [loaded] = await files.loadAgentThreads(SOURCE)
    expect(loaded).toEqual(sent!)
    expect(calls[0]!.thread.anchor).toBeNull()
  })

  test("the thread is in the panel's list as soon as it is stored, as the watcher skips riff's own writes", async () => {
    const d = deps(recording().dispatch)
    const sent = await sendAgentMessage(d, { kind: "new", anchor }, "why?")
    expect(d.agentThreads.threads()).toEqual([sent!])
  })

  test("an empty message is neither stored nor dispatched", async () => {
    const { calls, dispatch } = recording()
    expect(await sendAgentMessage(deps(dispatch), { kind: "new", anchor }, "  \n ")).toBeNull()
    expect(calls).toEqual([])
    expect(await files.loadAgentThreads(SOURCE)).toEqual([])
  })

  test("a failure is said until the next message: a reply to riff clears it, on disk and in the list", async () => {
    await files.createThread(SOURCE, { id: "t1", anchor, message: { author: "you", at: "2026-12-14T09:00:00.000Z", body: "/opencode fix it" } })
    await files.patchThread(SOURCE, "t1", { state: "failed", summary: "no session" })
    const { calls, dispatch } = recording()
    const d = deps(dispatch)
    await sendAgentMessage(d, { kind: "reply", threadId: "t1" }, "what went wrong?")
    const [stored] = await files.loadAgentThreads(SOURCE)
    expect([stored!.state, stored!.summary]).toEqual(["idle", null])
    expect([calls[0]!.thread.state, calls[0]!.thread.summary]).toEqual(["idle", null])
    expect(d.agentThreads.threads()[0]!.state).toBe("idle")
  })

  test("a reply to a thread that is gone is dropped, not written into a new folder", async () => {
    const { calls, dispatch } = recording()
    expect(await sendAgentMessage(deps(dispatch), { kind: "reply", threadId: "gone" }, "hello?")).toBeNull()
    expect(calls).toEqual([])
    expect(await files.loadAgentThreads(SOURCE)).toEqual([])
  })
})

test("resolving, and opening again, is written to the thread and shown at once", async () => {
  const created = await files.createThread(SOURCE, { id: "t1", anchor, message: { author: "you", at: "2026-12-14T09:00:00.000Z", body: "why?" } })
  const d = deps(recording().dispatch)
  d.agentThreads.set([created])
  await setAgentThreadResolved(d, created, true)
  expect((await files.loadAgentThreads(SOURCE))[0]!.resolved).toBe(true)
  expect(d.agentThreads.threads()[0]!.resolved).toBe(true)
  await setAgentThreadResolved(d, d.agentThreads.threads()[0]!, false)
  expect((await files.loadAgentThreads(SOURCE))[0]!.resolved).toBe(false)
  expect(d.agentThreads.threads()[0]!.resolved).toBe(false)
})
