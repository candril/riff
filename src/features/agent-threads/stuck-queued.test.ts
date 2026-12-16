import { afterAll, afterEach, expect, test } from "bun:test"
import { cp, mkdtemp, readFile, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { connectOpencode } from "../../providers/opencode/transport-server"
import type { OpencodeTransport } from "../../providers/opencode/transport"
import { agentThreadsDir, loadAgentThreads } from "../../storage/agent-threads"
import { followOpencodeEvents } from "./events"
import { createOpencodeLink } from "./link"

/*
 * Dg.GalaxusAbos#1827 as riff 0.5.0+8af8274f left it: three threads stored
 * `queued` that a restart never moved. Two end in opencode's reply (written by
 * `riff threads reply`); the third, "/oc remove this comment", has no reply in
 * the thread at all, and only the lead's history says its subagent finished.
 */
const FIXTURE = join(import.meta.dir, "fixtures/galaxusabos-1827")
const SOURCE = "gh:owner/repo#1827"
const REMOVE_COMMENT = "c0aa6bdd-23f0-458d-a6e6-d41887a306ec"
const MOVED = "af011ad6-ff9b-42b6-923a-0c7561300ba3"
const NO_INTERMEDIATE = "a0c506ef-665c-456a-b028-cc719c1a28ca"

interface Recorded {
  lead: string
  messages: { time?: { created?: number } }[]
  children: unknown[]
  childMessages: Record<string, unknown[]>
  childDiffs: Record<string, unknown[]>
}

const roots: string[] = []
const home = process.env.HOME
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
let transport: OpencodeTransport | null = null
afterEach(() => {
  transport?.close()
  transport = null
  process.env.HOME = home
})

async function fixtureHome(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "riff-stuck-queued-"))
  roots.push(root)
  process.env.HOME = root
  await cp(join(FIXTURE, "agent-threads"), agentThreadsDir(SOURCE), { recursive: true })
}

/**
 * opencode's server as it answered on 2026-12-16, newest first, paged with a
 * cursor as the real one does; a `limit` over 200 is refused with the 400 it
 * gave riff, which is what kept recovery from ever reading the lead's history.
 */
function recordedServer(recorded: Recorded, filler = 0) {
  const lead = recorded.lead
  const newest = Math.max(...recorded.messages.map((m) => m.time?.created ?? 0))
  // Later turns of a busy lead, piled on top of riff's prompts.
  const later = Array.from({ length: filler }, (_, i) => ({ type: "assistant", time: { created: newest + 1000 + i }, content: [] }))
  const desc = [...recorded.messages, ...later].reverse()
  const encoder = new TextEncoder()
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const path = url.pathname
    if (path === "/api/event") {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encoder.encode(`data: {"type":"server.connected","data":{}}\n\n`))
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")))
        },
      })
      return new Response(body, { headers: { "content-type": "text/event-stream" } })
    }
    if (path === `/api/session/${lead}/message`) {
      const limit = Number(url.searchParams.get("limit") ?? 50)
      if (limit > 200) return Response.json({ _tag: "InvalidRequestError", message: "Expected a value less than or equal to 200" }, { status: 400 })
      const from = Number(url.searchParams.get("cursor") ?? 0)
      const page = desc.slice(from, from + limit)
      const next = from + limit < desc.length ? String(from + limit) : null
      return Response.json({ data: page, cursor: { next } })
    }
    if (path === `/api/session/${lead}/inbox`) return Response.json({ data: [] })
    if (path === `/api/session/${lead}`) return Response.json({ data: { id: lead } })
    if (path === "/api/session") return Response.json({ data: recorded.children })
    if (path === "/api/session/active") return Response.json({ data: {} })
    const child = path.match(/^\/api\/session\/([^/]+)\/(message|diff)$/)
    if (child) {
      const [, id, what] = child
      return Response.json({ data: (what === "diff" ? recorded.childDiffs : recorded.childMessages)[id!] ?? [] })
    }
    return new Response("not found", { status: 404 })
  }
}

const stateOf = async () => new Map((await loadAgentThreads(SOURCE)).map((t) => [t.id, t.state]))

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("a thread stored queued under opencode's reply loads as done, with no session to ask", async () => {
  await fixtureHome()
  const states = await stateOf()
  expect(states.get(MOVED)).toBe("done")
  expect(states.get(NO_INTERMEDIATE)).toBe("done")
  // Nothing in the thread says it was answered: only the session can.
  expect(states.get(REMOVE_COMMENT)).toBe("queued")
  // Read, never rewritten: thread.md still says what riff stored.
  expect(await readFile(join(agentThreadsDir(SOURCE), MOVED, "thread.md"), "utf8")).toContain("state: queued")
})

for (const [name, filler] of [
  ["right behind riff's prompts", 0],
  ["buried under 450 later messages of the lead", 450],
] as const) {
  test(`all three load as done once the session is linked, the prompt ${name}`, async () => {
    await fixtureHome()
    const recorded = JSON.parse(await readFile(join(FIXTURE, "session.json"), "utf8")) as Recorded
    const link = JSON.parse(await readFile(join(FIXTURE, "opencode.json"), "utf8"))
    let threads = await loadAgentThreads(SOURCE)
    const service = { url: "http://127.0.0.1:4000", password: "secret" }
    const opened = createOpencodeLink({
      load: async () => link,
      connect: async () => (transport = connectOpencode({ lead: recorded.lead, service, fetch: recordedServer(recorded, filler), retryMs: 1, maxRetryMs: 2 })),
      save: async () => {},
      clear: async () => {},
      setLinkedSession: () => {},
      threads: () => threads,
      follow: (t) => followOpencodeEvents(t, { source: SOURCE }),
    })
    await opened.restore(SOURCE)
    await until(async () => (await stateOf()).get(REMOVE_COMMENT) === "done")

    threads = await loadAgentThreads(SOURCE)
    expect(threads.filter((t) => [REMOVE_COMMENT, MOVED, NO_INTERMEDIATE].includes(t.id)).map((t) => [t.id, t.state])).toEqual([
      [REMOVE_COMMENT, "done"],
      [MOVED, "done"],
      [NO_INTERMEDIATE, "done"],
    ])
    const removed = threads.find((t) => t.id === REMOVE_COMMENT)!
    expect(removed.messages.at(-1)).toMatchObject({
      author: "opencode",
      body: "I removed the comment in change wpupvypy and moved the bookmark to it; the build passes and nothing is pushed.",
    })
    expect(removed.summary).toBe("edited 1 file")
    opened.close()
  })
}

test("threads read after the link came up are still followed", async () => {
  await fixtureHome()
  const recorded = JSON.parse(await readFile(join(FIXTURE, "session.json"), "utf8")) as Recorded
  const link = JSON.parse(await readFile(join(FIXTURE, "opencode.json"), "utf8"))
  let threads: Awaited<ReturnType<typeof loadAgentThreads>> = []
  const service = { url: "http://127.0.0.1:4000", password: "secret" }
  const opened = createOpencodeLink({
    load: async () => link,
    connect: async () => (transport = connectOpencode({ lead: recorded.lead, service, fetch: recordedServer(recorded), retryMs: 1, maxRetryMs: 2 })),
    save: async () => {},
    clear: async () => {},
    setLinkedSession: () => {},
    threads: () => threads,
    follow: (t) => followOpencodeEvents(t, { source: SOURCE }),
  })
  await opened.restore(SOURCE)
  threads = await loadAgentThreads(SOURCE)
  opened.followWaiting()
  await until(async () => (await stateOf()).get(REMOVE_COMMENT) === "done")
  expect((await stateOf()).get(REMOVE_COMMENT)).toBe("done")
  opened.close()
})
