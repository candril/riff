import { test, expect, afterAll, afterEach, beforeEach } from "bun:test"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { agentThreadsDir, appendMessage, createThread, setThreadState, toggleReaction } from "./agent-threads"
import { watchAgentThreads, type StopWatching } from "./agent-threads-watch"
import type { AgentThreadAnchor } from "../features/agent-threads/types"

const SOURCE = "gh:owner/repo#9"
const anchor: AgentThreadAnchor = { filename: "src/a.ts", line: 3, side: "RIGHT", anchorHash: "h" }
const roots: string[] = []
const home = process.env.HOME
let stops: StopWatching[] = []

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "riff-agent-watch-"))
  roots.push(root)
  process.env.HOME = root
})

afterEach(() => {
  for (const stop of stops) stop()
  stops = []
  process.env.HOME = home
})

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Until the watcher reported something, then a little longer so a second report would show. fs events come late on a loaded machine. */
async function reported(calls: string[][]) {
  for (let waited = 0; calls.length === 0 && waited < 3000; waited += 20) await sleep(20)
  await sleep(100)
}

function watchFor(opts: Parameters<typeof watchAgentThreads>[2] = {}) {
  const calls: string[][] = []
  const stop = watchAgentThreads(SOURCE, (ids) => calls.push(ids), { debounceMs: 30, ...opts })
  stops.push(stop)
  return { calls, stop }
}

const externalMessage = (threadId: string, name: string) =>
  writeFile(
    join(agentThreadsDir(SOURCE), threadId, name),
    "---\nauthor: opencode\nat: 2026-12-14T10:00:00.000Z\n---\nhello\n"
  )

test("an external write fires once, with the thread's id", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const { calls, stop } = watchFor()
  await stop.ready
  await externalMessage(thread.id, "20261214T100000.000Z-opencode-aaaa.md")
  await reported(calls)
  expect(calls).toEqual([[thread.id]])
})

test("riff's own writes do not fire", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const { calls, stop } = watchFor({ active: () => true, pollMs: 50 })
  await stop.ready
  await appendMessage(SOURCE, thread.id, { author: "you", at: new Date().toISOString(), body: "hi" })
  await setThreadState(SOURCE, thread.id, "working")
  await createThread(SOURCE, { anchor, message: { author: "you", at: new Date().toISOString(), body: "new" } })
  await sleep(300)
  expect(calls).toEqual([])
})

test("the poll catches a change fs.watch missed, while active", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const { calls, stop } = watchFor({ fsWatch: false, active: () => true, pollMs: 50 })
  await stop.ready
  await externalMessage(thread.id, "20261214T100000.000Z-opencode-bbbb.md")
  await reported(calls)
  expect(calls).toEqual([[thread.id]])
})

test("the poll stays idle while no thread is active", async () => {
  const thread = await createThread(SOURCE, { anchor })
  let isActive = false
  const { calls, stop } = watchFor({ fsWatch: false, active: () => isActive, pollMs: 50 })
  await stop.ready
  await externalMessage(thread.id, "20261214T100000.000Z-opencode-cccc.md")
  await sleep(250)
  expect(calls).toEqual([])
  isActive = true
  await reported(calls)
  expect(calls).toEqual([[thread.id]])
})

test("an external removal fires", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const { calls, stop } = watchFor()
  await stop.ready
  await rm(join(agentThreadsDir(SOURCE), thread.id), { recursive: true })
  await reported(calls)
  expect(calls).toEqual([[thread.id]])
})

test("nothing fires after stop", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const { calls, stop } = watchFor({ active: () => true, pollMs: 50 })
  await stop.ready
  stop()
  await externalMessage(thread.id, "20261214T100000.000Z-opencode-dddd.md")
  await sleep(250)
  expect(calls).toEqual([])
})

test("a reaction another process writes is reported for its thread; riff's own is not", async () => {
  const thread = await createThread(SOURCE, { anchor })
  const answer = await appendMessage(SOURCE, thread.id, { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?" })
  const { calls, stop } = watchFor()
  await stop.ready
  await toggleReaction(SOURCE, thread.id, answer, "+1")
  await sleep(300)
  expect(calls).toEqual([])
  await writeFile(join(agentThreadsDir(SOURCE), thread.id, "reactions.md"), `---\n${answer}: +1 eyes\n---\n`)
  await reported(calls)
  expect(calls).toEqual([[thread.id]])
})
