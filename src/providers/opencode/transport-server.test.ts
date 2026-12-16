import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpencodeEvent, OpencodeTransport } from "./transport"
import { basicAuth, connectLinkedSession, connectOpencode, readService } from "./transport-server"
import { createTracker, type ServerEvent } from "./transport-tracker"

// Recorded from opencode 2.4.4: a lead session asked to reply without a
// subagent (thread fx-none), then a child titled "riff thread fx-1" that
// writes one file and offers to push, then the lead woken by its result.
const FIXTURE = readFileSync(join(import.meta.dir, "fixtures/opencode-2.4.4-thread.sse"), "utf8")
const FIXTURE_LEAD = "ses_d8be59231ffeQFw3UkXDLMb3SS"
const FIXTURE_CHILD = "ses_d8be585ceffe3CZEBqqqBpQKTb"
const FIXTURE_INBOX = "msg_2741a6df10010MhbT7aIQ6czbh"

const fixtureEvents = (): ServerEvent[] =>
  FIXTURE.split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as ServerEvent)

const expectedFixture: OpencodeEvent[] = [
  { kind: "queued", threadId: "fx-none" },
  { kind: "working", threadId: "fx-none" },
  { kind: "result", threadId: "fx-none", text: "ok", summary: "no edits", offersPush: false },
  { kind: "done", threadId: "fx-none" },
  { kind: "working", threadId: "fx-1" },
  { kind: "result", threadId: "fx-1", text: "Done. Want me to push?", summary: "edited 1 file", offersPush: true },
  { kind: "done", threadId: "fx-1" },
]

test("the recorded stream replays through the tracker", () => {
  const tracker = createTracker(FIXTURE_LEAD)
  const events = [...tracker.sent("fx-none", FIXTURE_INBOX), ...tracker.follow("fx-1")]
  for (const event of fixtureEvents()) events.push(...tracker.apply(event))
  expect(events).toEqual(expectedFixture)
  expect(tracker.childOf("fx-1")).toBe(FIXTURE_CHILD)
})

interface Call {
  method: string
  path: string
  body: unknown
  auth: string | null
}

/** A server whose event stream the test writes to, and whose other routes answer from `routes`. */
function fakeServer(routes: Record<string, (call: Call) => unknown> = {}) {
  const calls: Call[] = []
  const encoder = new TextEncoder()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let streams = 0
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input)
    const call: Call = {
      method: init?.method ?? "GET",
      path: url.pathname + url.search,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
    }
    calls.push(call)
    if (url.pathname === "/api/event") {
      streams++
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c
        },
      })
      init?.signal?.addEventListener("abort", () => controller?.error(new Error("aborted")))
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
    }
    const key = `${call.method} ${url.pathname}`
    const route = routes[key]
    if (!route) return new Response("not found", { status: 404 })
    const result = route(call)
    return result instanceof Response ? result : Response.json(result)
  }
  return {
    calls,
    fetch,
    streams: () => streams,
    push(frames: string) {
      controller!.enqueue(encoder.encode(frames))
    },
    end() {
      controller!.close()
    },
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 15))

const LEAD = "ses_lead"
const defaultRoutes = {
  "GET /api/session": () => ({ data: [] }),
  "GET /api/session/active": () => ({ data: {} }),
}

let transport: OpencodeTransport | null = null
afterEach(() => transport?.close())

function open(server: ReturnType<typeof fakeServer>, lead = LEAD) {
  transport = connectOpencode({
    lead,
    service: { url: "http://127.0.0.1:4000/", password: "secret" },
    fetch: server.fetch,
    retryMs: 1,
    maxRetryMs: 2,
  })
  const events: OpencodeEvent[] = []
  transport.on((event) => events.push(event))
  return { transport, events }
}

describe("connectOpencode", () => {
  test("replays the recorded stream: the send queues, the child is followed to its result", async () => {
    const server = fakeServer({
      ...defaultRoutes,
      [`POST /api/session/${FIXTURE_LEAD}/prompt`]: () => ({ data: { id: FIXTURE_INBOX } }),
    })
    const { transport, events } = open(server, FIXTURE_LEAD)
    await settle()
    const [connected, ...rest] = FIXTURE.split("\n\n")
    server.push(connected + "\n\n")
    await transport.send("fx-none", "please answer")
    transport.follow("fx-1")
    server.push(rest.join("\n\n"))
    await settle()
    expect(events).toEqual(expectedFixture)

    const prompt = server.calls.find((c) => c.path.endsWith("/prompt"))!
    expect(prompt.body).toEqual({ text: "please answer", delivery: "queue", metadata: { riffThreadId: "fx-none" } })
    expect(prompt.auth).toBe("Basic " + Buffer.from("opencode:secret").toString("base64"))
  })

  test("sendLead posts to the lead without a thread", async () => {
    const server = fakeServer({ ...defaultRoutes, [`POST /api/session/${LEAD}/prompt`]: () => ({ data: { id: "m" } }) })
    const { transport, events } = open(server)
    await transport.sendLead("push")
    expect(server.calls.find((c) => c.path.endsWith("/prompt"))!.body).toEqual({ text: "push", delivery: "queue" })
    expect(events).toEqual([])
  })

  test("a refused send rejects and queues nothing", async () => {
    const server = fakeServer({
      ...defaultRoutes,
      [`POST /api/session/${LEAD}/prompt`]: () => new Response("gone", { status: 404 }),
    })
    const { transport, events } = open(server)
    await expect(transport.send("t", "x")).rejects.toThrow(/404/)
    expect(events).toEqual([])
  })

  test("exists: a live session yes; archived, missing or unreachable no", async () => {
    const server = fakeServer({
      ...defaultRoutes,
      "GET /api/session/ses_live": () => ({ data: { id: "ses_live", time: { created: 1, updated: 2 } } }),
      "GET /api/session/ses_old": () => ({ data: { id: "ses_old", time: { created: 1, updated: 2, archived: 3 } } }),
    })
    const { transport } = open(server)
    expect(await transport.exists("ses_live")).toBe(true)
    expect(await transport.exists("ses_old")).toBe(false)
    expect(await transport.exists("ses_gone")).toBe(false)

    const down = connectOpencode({
      lead: LEAD,
      service: { url: "http://127.0.0.1:1", password: "x" },
      fetch: async () => {
        throw new Error("ECONNREFUSED")
      },
      retryMs: 1,
      maxRetryMs: 1,
    })
    expect(await down.exists("ses_live")).toBe(false)
    down.close()
  })

  test("interrupt stops the thread's child and fails it stopped, or takes a queued prompt back out of the inbox", async () => {
    let sent = 0
    const server = fakeServer({
      ...defaultRoutes,
      [`POST /api/session/${LEAD}/prompt`]: () => ({ data: { id: `in${++sent}` } }),
      "POST /api/session/ses_c/interrupt": () => ({ interrupted: true }),
      [`DELETE /api/session/${LEAD}/inbox/in2`]: () => ({ data: true }),
    })
    const { transport, events } = open(server)
    await settle()
    await transport.send("a", "x")
    await transport.send("b", "y")
    server.push(
      `data: ${JSON.stringify({ type: "session.created", data: { sessionID: "ses_c", parentID: LEAD, title: "thread a" } })}\n\n`
    )
    await settle()
    await transport.interrupt("a")
    await transport.interrupt("b")
    expect(server.calls.some((c) => c.method === "POST" && c.path === "/api/session/ses_c/interrupt")).toBe(true)
    expect(server.calls.some((c) => c.method === "DELETE" && c.path === `/api/session/${LEAD}/inbox/in2`)).toBe(true)
    expect(events).toContainEqual({ kind: "failed", threadId: "a", reason: "stopped" })
    expect(events).toContainEqual({ kind: "failed", threadId: "b", reason: "stopped before opencode started it" })
  })

  test("a thread followed after a restart is recovered from the lead's messages", async () => {
    const server = fakeServer({
      "GET /api/session": () => ({ data: [{ id: "ses_c", parentID: LEAD, title: "riff thr", outcome: "succeeded", time: { created: 200 } }] }),
      "GET /api/session/active": () => ({ data: {} }),
      [`GET /api/session/${LEAD}/message`]: () => ({
        // newest first, as asked
        data: [
          { type: "idle", time: { created: 170 } },
          { type: "assistant", time: { created: 160 }, content: [{ type: "text", text: "A subagent is on it." }] },
          { type: "user", time: { created: 150 }, metadata: { riffThreadId: "thr" } },
        ],
      }),
      [`GET /api/session/${LEAD}/inbox`]: () => ({ data: [] }),
      "GET /api/session/ses_c/message": () => ({ data: [{ type: "assistant", content: [{ type: "text", text: "Fixed." }] }] }),
      "GET /api/session/ses_c/diff": () => ({ data: [{}] }),
    })
    const { transport, events } = open(server)
    transport.follow("thr", { since: 100 })
    await settle()
    server.push(`data: {"type":"server.connected","data":{}}\n\n`)
    await settle()
    await settle()
    expect(events).toEqual([
      { kind: "result", threadId: "thr", text: "Fixed.", summary: "edited 1 file", offersPush: false },
      { kind: "done", threadId: "thr" },
    ])
    expect(server.calls.some((c) => c.path.startsWith(`/api/session/${LEAD}/message?order=desc`))).toBe(true)
  })

  test("after a dropped stream it reconnects and reconciles from the session list", async () => {
    let listed: unknown[] = []
    let active: Record<string, unknown> = {}
    const server = fakeServer({
      "GET /api/session": () => ({ data: listed }),
      "GET /api/session/active": () => ({ data: active }),
      "GET /api/session/ses_c/message": () => ({
        data: [
          { type: "assistant", content: [{ type: "tool", name: "write" }] },
          { type: "assistant", content: [{ type: "text", text: "All fixed." }] },
        ],
      }),
      "GET /api/session/ses_c/diff": () => ({ data: [{}, {}] }),
    })
    const { transport, events } = open(server)
    transport.follow("thr")
    await settle()
    listed = [{ id: "ses_c", parentID: LEAD, title: "thr" }]
    active = { ses_c: { type: "running" } }
    server.push(`data: {"type":"server.connected","data":{}}\n\n`)
    await settle()
    expect(events).toEqual([{ kind: "working", threadId: "thr" }])

    server.end()
    listed = [{ id: "ses_c", parentID: LEAD, title: "thr", outcome: "succeeded" }]
    active = {}
    await settle()
    await settle()
    expect(server.streams()).toBe(2)
    server.push(`data: {"type":"server.connected","data":{}}\n\n`)
    await settle()
    await settle()
    expect(events.slice(1)).toEqual([
      { kind: "result", threadId: "thr", text: "All fixed.", summary: "edited 2 files", offersPush: false },
      { kind: "done", threadId: "thr" },
    ])
  })

  test("close stops the stream and the listeners", async () => {
    const server = fakeServer(defaultRoutes)
    const { transport, events } = open(server)
    await settle()
    transport.close()
    await settle()
    expect(server.streams()).toBe(1)
    expect(events).toEqual([])
  })
})

describe("readService", () => {
  test("reads url and password, and null for a missing or broken file", () => {
    const dir = mkdtempSync(join(tmpdir(), "riff-oc-"))
    const file = join(dir, "service.json")
    writeFileSync(file, JSON.stringify({ id: "x", url: "http://127.0.0.1:1", password: "pw", pid: 1 }))
    expect(readService(file)).toEqual({ url: "http://127.0.0.1:1", password: "pw" })
    writeFileSync(file, "{")
    expect(readService(file)).toBeNull()
    expect(readService(join(dir, "nope.json"))).toBeNull()
  })
})

describe("connectLinkedSession", () => {
  const link = { sessionID: LEAD, directory: "/repo", service: "http://127.0.0.1:4000" }
  const service = { url: "http://127.0.0.1:4000/", password: "secret" }

  test("probes the session with service.json's password, then connects to it as the lead", async () => {
    const server = fakeServer({ ...defaultRoutes, [`GET /api/session/${LEAD}`]: () => ({ data: { id: LEAD, time: {} } }) })
    transport = await connectLinkedSession(link, { readService: () => service, fetch: server.fetch })
    expect(transport).not.toBeNull()
    expect(server.calls[0]).toMatchObject({ path: `/api/session/${LEAD}` })
    expect(server.calls[0]!.auth).toBe("Basic " + Buffer.from("opencode:secret").toString("base64"))
    expect(basicAuth(service)).toBe(server.calls[0]!.auth!)
    await settle()
    expect(server.streams()).toBe(1)
  })

  test("no service.json is no opencode, and nothing is asked", async () => {
    const server = fakeServer()
    const dir = mkdtempSync(join(tmpdir(), "riff-linked-"))
    expect(
      await connectLinkedSession(link, { readService: () => readService(join(dir, "nope.json")), fetch: server.fetch })
    ).toBeNull()
    expect(server.calls).toEqual([])
  })

  test("a 401 is no opencode, and no stream opens", async () => {
    const server = fakeServer({ [`GET /api/session/${LEAD}`]: () => new Response("unauthorized", { status: 401 }) })
    expect(await connectLinkedSession(link, { readService: () => service, fetch: server.fetch })).toBeNull()
    await settle()
    expect(server.streams()).toBe(0)
  })

  test("a gone or archived session, or a refused server, is no opencode", async () => {
    const gone = fakeServer()
    expect(await connectLinkedSession(link, { readService: () => service, fetch: gone.fetch })).toBeNull()
    const archived = fakeServer({ [`GET /api/session/${LEAD}`]: () => ({ data: { time: { archived: 1 } } }) })
    expect(await connectLinkedSession(link, { readService: () => service, fetch: archived.fetch })).toBeNull()
    const refused = async () => {
      throw new Error("ECONNREFUSED")
    }
    expect(await connectLinkedSession(link, { readService: () => service, fetch: refused })).toBeNull()
  })
})
