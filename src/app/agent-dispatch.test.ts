import { afterAll, beforeEach, afterEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { sendAgentMessage } from "../features/agent-threads/compose"
import { createAgentThreadsState, type AgentThreadsLoader } from "../features/agent-threads/state"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../providers/opencode/fake-transport"
import { loadAgentThread, loadAgentThreads } from "../storage/agent-threads"
import { TWO_FILES } from "../testing/diffs"
import { parseDiff } from "../utils/diff-parser"
import { createAgentDispatch } from "./agent-dispatch"

const SOURCE = "gh:owner/repo#1"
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

function setup(found: CardoSession | null = SESSION, demo = false, loader: AgentThreadsLoader = () => loadAgentThreads(SOURCE)) {
  const agentThreads = createAgentThreadsState(loader)
  const riff = fakeAgent()
  const transports: FakeTransport[] = []
  let pushes = 0
  const app = createAgentDispatch({
    demo,
    agent: () => riff.agent,
    agentThreads,
    source: () => SOURCE,
    files: () => files,
    reload: () => agentThreads.load(),
    render: () => {},
    afterPush: () => void pushes++,
    link: {
      load: async () => found,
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
  const thread = (await send("/opencode inline this"))!
  expect(transport.sent).toHaveLength(1)
  expect(transport.sent[0]!.prompt).toBe(`riff thread ${thread.id} · owner/repo#1 · src/greet.ts:2\n\nyou: inline this`)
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

test("riff's answer, two invites and a plain message riff answers leave the thread done, on disk and in the panel", async () => {
  // The invite's reload, which nothing waits for, is slow: it lands after opencode's reports that followed it.
  let slowInviteRead = false
  const slowWhileQueued: AgentThreadsLoader = async () => {
    const threads = await loadAgentThreads(SOURCE)
    if (slowInviteRead && threads.some((t) => t.state === "queued")) {
      slowInviteRead = false
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return threads
  }
  const { app, agentThreads, riff, transports, send } = setup(SESSION, false, slowWhileQueued)
  await app.relink()
  const transport = transports[0]!
  const thread = (await send("hi there"))!
  const stored = async () => (await loadAgentThread(SOURCE, thread.id))!
  const shown = () => agentThreads.threads().find((t) => t.id === thread.id)!
  riff.answer("Hi. Ask me about any file.")
  await eventually(async () => expect((await stored()).messages.map((m) => m.author)).toEqual(["you", "riff"]))

  for (const [ask, reply] of [
    ["/opencode does this work?", "Yes, the mention reaches opencode."],
    ["/opencode set the status to approved", "Not setting it yet."],
  ] as const) {
    slowInviteRead = true
    await send(ask, thread.id)
    transport.emit({ kind: "working", threadId: thread.id })
    await eventually(async () => expect((await stored()).state).toBe("working"))
    transport.emit({ kind: "result", threadId: thread.id, text: reply, summary: "no edits", offersPush: false })
    transport.emit({ kind: "done", threadId: thread.id })
    await eventually(async () => expect((await stored()).state).toBe("done"))
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(shown().state).toBe("done")
  }

  await send("but we resolve them before merging", thread.id)
  riff.answer("That message didn't mention /opencode.")
  await eventually(async () => {
    expect((await stored()).messages.map((m) => m.author)).toEqual(["you", "riff", "you", "opencode", "you", "opencode", "you", "riff"])
    expect(shown().messages).toHaveLength(8)
  })
  expect((await stored()).state).toBe("done")
  expect(shown().state).toBe("done")
  expect(agentThreads.pending()).toBe(false)
})

test("a failed subagent fails the thread with its reason", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const thread = (await send("/opencode fix it"))!
  transports[0]!.emit({ kind: "failed", threadId: thread.id, reason: "opencode failed before starting a subagent: rate limited" })
  await eventually(async () => {
    const failed = (await loadAgentThread(SOURCE, thread.id))!
    expect(failed.state).toBe("failed")
    expect(failed.summary).toBe("opencode failed before starting a subagent: rate limited")
    // Said on opencode's row, not as a message of riff's.
    expect(failed.messages.at(-1)!.author).toBe("you")
  })
})

test("a thread opencode defers stays queued with its answer, and the subagent started later finishes it", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const thread = (await send("/opencode fix it"))!
  const transport = transports[0]!
  transport.emit({ kind: "deferred", threadId: thread.id, text: "Queued behind aa92bdc2, which edits the same commit." })
  await eventually(async () => {
    const queued = (await loadAgentThread(SOURCE, thread.id))!
    expect(queued.state).toBe("queued")
    expect(queued.summary).toBeNull()
    expect(queued.messages.at(-1)).toMatchObject({ author: "opencode", body: "Queued behind aa92bdc2, which edits the same commit." })
  })
  transport.emit({ kind: "working", threadId: thread.id })
  await eventually(async () => {
    const working = (await loadAgentThread(SOURCE, thread.id))!
    expect(working.state).toBe("working")
    expect(working.summary).toBeNull()
  })
  transport.emit({ kind: "result", threadId: thread.id, text: "Fixed.", summary: "edited 1 file", offersPush: false })
  transport.emit({ kind: "done", threadId: thread.id })
  await eventually(async () => {
    const done = (await loadAgentThread(SOURCE, thread.id))!
    expect(done.state).toBe("done")
    expect(done.summary).toBe("edited 1 file")
    expect(done.messages.map((m) => m.author)).toEqual(["you", "opencode", "opencode"])
  })
})

test("a deferral with nothing to say adds no message", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const thread = (await send("/opencode fix it"))!
  transports[0]!.emit({ kind: "deferred", threadId: thread.id, text: "" })
  // Each thread's writes run in order, so once the second deferral's message is there the first has been written.
  transports[0]!.emit({ kind: "deferred", threadId: thread.id, text: "Still waiting." })
  await eventually(async () => {
    const queued = (await loadAgentThread(SOURCE, thread.id))!
    expect(queued.messages.map((m) => m.body)).toEqual(["/opencode fix it", "Still waiting."])
    expect(queued.state).toBe("queued")
  })
})

test("two threads are tracked apart", async () => {
  const { app, transports, send } = setup()
  await app.relink()
  const a = (await send("/opencode one"))!
  const b = (await send("/opencode two"))!
  const transport = transports[0]!
  transport.emit({ kind: "working", threadId: a.id })
  transport.emit({ kind: "failed", threadId: b.id, reason: "stopped" })
  transport.emit({ kind: "result", threadId: a.id, text: "done a", summary: "no edits", offersPush: false })
  transport.emit({ kind: "done", threadId: a.id })
  await eventually(async () => {
    const [ta, tb] = [(await loadAgentThread(SOURCE, a.id))!, (await loadAgentThread(SOURCE, b.id))!]
    expect([ta.state, ta.summary, ta.messages.at(-1)!.body]).toEqual(["done", "no edits", "done a"])
    expect([tb.state, tb.summary]).toEqual(["failed", "stopped"])
  })
  expect(transport.sent.map((s) => s.threadId)).toEqual([a.id, b.id])
})

test("a push in the session runs the after-push path", async () => {
  const { app, transports, pushes } = setup()
  await app.relink()
  transports[0]!.emit({ kind: "pushed" })
  expect(pushes()).toBe(1)
})

test("no session chosen and no picker: /opencode goes to riff's agent and nothing to opencode", async () => {
  const { app, agentThreads, transports, riff, send } = setup(null)
  await app.relink()
  expect(agentThreads.linkedSession()).toBeNull()
  const thread = (await send("/opencode fix it"))!
  expect(transports).toHaveLength(0)
  expect(riff.asked[0]).toContain("/opencode fix it")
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

test("--demo never links the stored session", async () => {
  const { app, agentThreads, transports } = setup(SESSION, true)
  await app.relink()
  expect(transports).toHaveLength(0)
  expect(agentThreads.linkedSession()).toBeNull()
})
