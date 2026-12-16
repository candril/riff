import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { createAgentThreadsState } from "../features/agent-threads/state"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../providers/opencode/fake-transport"
import { loadAgentThreads } from "../storage/agent-threads"
import { createAgentDispatch } from "./agent-dispatch"

const SOURCE = "local"
const SESSION: CardoSession = { sessionID: "ses_lead", directory: "/repo", service: "http://127.0.0.1:4096" }

const roots: string[] = []
let home: string | undefined
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-result-"))
  roots.push(root)
  process.env.HOME = root
})
afterEach(() => {
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

test("a thread's result tells the app, so a local review reloads its diff; other reports do not, nor results after close", async () => {
  const agentThreads = createAgentThreadsState(() => loadAgentThreads(SOURCE))
  const transports: FakeTransport[] = []
  let results = 0
  const app = createAgentDispatch({
    demo: false,
    agent: () => fakeAgent().agent,
    agentThreads,
    source: () => SOURCE,
    files: () => [],
    reload: () => agentThreads.load(),
    render: () => {},
    afterPush: () => {},
    resulted: () => void results++,
    link: {
      load: async () => SESSION,
      connect: async () => {
        const transport = createFakeTransport([SESSION.sessionID])
        transports.push(transport)
        return transport
      },
      save: async () => {},
    },
  })
  await app.relink()
  const transport = transports[0]!
  transport.emit({ kind: "working", threadId: "t1" })
  transport.emit({ kind: "done", threadId: "t1" })
  expect(results).toBe(0)
  transport.emit({ kind: "result", threadId: "t1", text: "Done.", summary: "edited 1 file", offersPush: false })
  expect(results).toBe(1)
  app.close()
  transport.emit({ kind: "result", threadId: "t1", text: "Again.", summary: "", offersPush: false })
  expect(results).toBe(1)
})
