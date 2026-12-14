import { afterAll, beforeEach, afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { sendAgentMessage } from "../features/agent-threads/compose"
import { createAgentThreadsState } from "../features/agent-threads/state"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../providers/opencode/fake-transport"
import { loadAgentThread, loadAgentThreads } from "../storage/agent-threads"
import { TWO_FILES } from "../testing/diffs"
import { parseDiff } from "../utils/diff-parser"
import { createAgentDispatch } from "./agent-dispatch"

const SOURCE = "gh:owner/repo#1"
const PR = "https://github.com/owner/repo/pull/1"
const SESSION: CardoSession = { sessionID: "ses_lead", directory: "/repo", service: "http://127.0.0.1:4096" }
const files = parseDiff(TWO_FILES)
const anchor = { filename: "src/greet.ts", line: 2, side: "RIGHT" as const }

const roots: string[] = []
let home: string | undefined
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-dispatch-"))
  roots.push(root)
  process.env.HOME = root
})
afterEach(() => {
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

/** The events' writes are not awaited by anyone the test holds, so it asks the files again until they agree, for up to two seconds. */
async function eventually(check: () => Promise<void>) {
  for (let waited = 0; ; waited += 5) {
    try {
      return await check()
    } catch (error) {
      if (waited >= 2000) throw error
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

/** For a write that must not happen: a few ticks in which it would have. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 1))
}

function setup(found: CardoSession | null = SESSION, demo = false) {
  const agentThreads = createAgentThreadsState(() => loadAgentThreads(SOURCE))
  const riff = fakeAgent()
  const transports: FakeTransport[] = []
  let pushes = 0
  const app = createAgentDispatch({
    demo,
    agent: () => riff.agent,
    agentThreads,
    source: () => SOURCE,
    prUrl: () => PR,
    files: () => files,
    reload: () => agentThreads.load(),
    render: () => {},
    afterPush: () => void pushes++,
    link: {
      lookup: async () => found,
      connect: async () => {
        const transport = createFakeTransport([SESSION.sessionID])
        transports.push(transport)
        return transport
      },
      save: async () => {},
    },
  })
  const send = (text: string, threadId?: string) =>
    sendAgentMessage(
      { source: SOURCE, agentThreads, dispatch: app.dispatch },
      threadId ? { kind: "reply", threadId } : { kind: "new", anchor },
      text
    )
  return { app, agentThreads, riff, transports, send, pushes: () => pushes }
}

test("an invite goes to the lead with the thread, and the session's reports land in thread.md", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const transport = transports[0]!
  const thread = (await send("@opencode inline this"))!
  expect(transport.sent).toHaveLength(1)
  expect(transport.sent[0]!.prompt).toContain(`riff thread ${thread.id}`)
  expect(transport.sent[0]!.prompt).toContain("@opencode inline this")
  expect(transport.sent[0]!.prompt).toContain("Anchor: src/greet.ts:2")
  await eventually(async () => expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("queued"))

  transport.emit({ kind: "working", threadId: thread.id })
  await eventually(async () => expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("working"))

  transport.emit({ kind: "result", threadId: thread.id, text: "Inlined it in src/greet.ts. Want me to push?", summary: "edited 1 file", offersPush: true })
  transport.emit({ kind: "done", threadId: thread.id })
  await eventually(async () => {
    const done = (await loadAgentThread(SOURCE, thread.id))!
    expect(done.state).toBe("done")
    expect(done.summary).toBe("edited 1 file")
    expect(done.messages.map((m) => m.author)).toEqual(["you", "opencode"])
    expect(done.messages[1]!.body).toBe("Inlined it in src/greet.ts. Want me to push?")
  })
})

test("a failed subagent fails the thread with its reason", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const thread = (await send("@opencode fix it"))!
  transports[0]!.emit({ kind: "failed", threadId: thread.id, reason: "opencode finished without starting a subagent for this thread" })
  await eventually(async () => {
    const failed = (await loadAgentThread(SOURCE, thread.id))!
    expect(failed.state).toBe("failed")
    expect(failed.messages.at(-1)!.body).toContain("without starting a subagent")
  })
})

test("two threads are tracked apart", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const a = (await send("@opencode one"))!
  const b = (await send("@opencode two"))!
  const transport = transports[0]!
  transport.emit({ kind: "working", threadId: a.id })
  transport.emit({ kind: "failed", threadId: b.id, reason: "stopped" })
  transport.emit({ kind: "result", threadId: a.id, text: "done a", summary: "no edits", offersPush: false })
  transport.emit({ kind: "done", threadId: a.id })
  await eventually(async () => {
    const [ta, tb] = [(await loadAgentThread(SOURCE, a.id))!, (await loadAgentThread(SOURCE, b.id))!]
    expect([ta.state, ta.summary, ta.messages.at(-1)!.body]).toEqual(["done", "no edits", "done a"])
    expect([tb.state, tb.summary]).toEqual(["failed", null])
  })
  expect(transport.sent.map((s) => s.threadId)).toEqual([a.id, b.id])
})

test("a push in the session runs the after-push path", async () => {
  const { app, transports, pushes } = setup()
  await app.relink()
  transports[0]!.emit({ kind: "pushed" })
  expect(pushes()).toBe(1)
})

test("no linked session: @opencode goes to riff's agent and nothing to opencode", async () => {
  const { app, agentThreads, transports, riff, send } = setup(null)
  await app.relink()
  expect(agentThreads.linkedSession()).toBeNull()
  const thread = (await send("@opencode fix it"))!
  expect(transports).toHaveLength(0)
  expect(riff.asked[0]).toContain("@opencode fix it")
  await settle()
  expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("idle")
})

test("plain text goes to riff's agent even with a session linked", async () => {
  const { app, agentThreads, transports, riff, send } = setup()
  await app.relink()
  expect(agentThreads.linkedSession()).toBe("ses_lead")
  await send("why this?")
  expect(transports[0]!.sent).toHaveLength(0)
  expect(riff.asked).toHaveLength(1)
})

test("--demo never looks a session up", async () => {
  const { app, agentThreads, transports } = setup(SESSION, true)
  await app.relink()
  expect(transports).toHaveLength(0)
  expect(agentThreads.linkedSession()).toBeNull()
})
