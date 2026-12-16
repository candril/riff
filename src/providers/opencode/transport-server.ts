/**
 * The opencode transport against a running opencode server (2.4, the API in
 * its own `/openapi.json`; the SDK on disk is older and differs).
 */
import { readFileSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { CardoSession } from "./cardo"
import type { OpencodeEvent, OpencodeTransport } from "./transport"
import { STOPPED } from "../../features/agent-threads/types"
import { createTracker, NOT_STARTED, type LeadMessage, type MissedEnd, type ServerEvent, type SessionInfo } from "./transport-tracker"
import { sseFrames, untilIdle } from "./transport-sse"

/** One page of the lead's messages: opencode refuses a `limit` over 200 with a 400. */
const RECOVER_PAGE = 200
/** How many pages back recovery reads at most, looking for riff's oldest prompt still unsettled. */
const RECOVER_PAGES = 5

export interface OpencodeService {
  url: string
  password: string
}

/** The local server opencode announces in its state dir, or null when it runs none. */
export function readService(
  path = join(process.env["XDG_STATE_HOME"] || join(homedir(), ".local/state"), "opencode/service.json")
): OpencodeService | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { url?: unknown; password?: unknown }
    if (typeof parsed.url !== "string" || typeof parsed.password !== "string") return null
    return { url: parsed.url, password: parsed.password }
  } catch {
    return null
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

export function basicAuth(service: OpencodeService): string {
  return "Basic " + Buffer.from(`opencode:${service.password}`).toString("base64")
}

export interface LinkedSessionOptions {
  readService?: () => OpencodeService | null
  fetch?: Fetch
  probeTimeoutMs?: number
  /** The urls of the opencode servers running on this machine; `lsof` by default. */
  discover?: () => Promise<string[]>
}

/**
 * Every opencode server listening on this machine, read off `lsof`: a TUI
 * attached to a server listens on nothing, so each listener is a server.
 * None when `lsof` is missing or slow.
 */
export async function discoverServers(): Promise<string[]> {
  try {
    const proc = Bun.spawn(["lsof", "-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-c", "opencode", "-c", ".opencode", "-F", "n"], {
      stdout: "pipe",
      stderr: "ignore",
      stdin: "ignore",
    })
    const timer = setTimeout(() => proc.kill(), 2000)
    const text = await new Response(proc.stdout).text().finally(() => clearTimeout(timer))
    await proc.exited
    return [...new Set(text.split("\n").flatMap((line) => {
      const port = line.match(/^n(?:127\.0\.0\.1|localhost|\[::1\]|\*):(\d+)$/)?.[1]
      return port ? [`http://127.0.0.1:${port}`] : []
    }))]
  } catch {
    return []
  }
}

/** service.json's server, then `urls`, then every other one running here. */
export async function opencodeServers(urls: readonly string[], options: LinkedSessionOptions = {}): Promise<OpencodeService[]> {
  const running = await (options.discover ?? discoverServers)().catch(() => [])
  return knownServers([...urls, ...running], options.readService)
}

const baseOf = (service: OpencodeService) => service.url.replace(/\/$/, "")
const fetchOf = (options: { fetch?: Fetch }): Fetch => options.fetch ?? ((input, init) => fetch(input, init))

/**
 * Every opencode server riff can ask: the one service.json announces, read
 * afresh on each call since a restarted opencode serves on a new port with a
 * new password, then each of `urls` (where a link was made) that is another.
 * service.json holds the only password riff knows, so it is tried there too.
 */
export function knownServers(urls: readonly string[] = [], read: () => OpencodeService | null = readService): OpencodeService[] {
  const announced = read()
  const servers: OpencodeService[] = announced ? [announced] : []
  for (const url of urls) {
    if (!url || servers.some((server) => baseOf(server) === url.replace(/\/$/, ""))) continue
    servers.push({ url, password: announced?.password ?? "" })
  }
  return servers
}

/**
 * What a server says of a session. Only an answer that it has no such
 * session, or has archived it, is `gone`; a refused or timed-out request, a
 * 401 or a server error says nothing about the session and is `unreachable`.
 */
export type SessionProbe = "exists" | "gone" | "unreachable"

export async function probeSession(service: OpencodeService, sessionID: string, options: LinkedSessionOptions = {}): Promise<SessionProbe> {
  try {
    const response = await fetchOf(options)(`${baseOf(service)}/api/session/${encodeURIComponent(sessionID)}`, {
      headers: { authorization: basicAuth(service) },
      signal: AbortSignal.timeout(options.probeTimeoutMs ?? 2000),
    })
    if (response.status === 404) return "gone"
    if (!response.ok) return "unreachable"
    const info = (await response.json()) as { data?: { time?: { archived?: number | null } } }
    return info.data && !info.data.time?.archived ? "exists" : "gone"
  } catch {
    return "unreachable"
  }
}

export type LocatedSession = { kind: "found"; service: OpencodeService } | { kind: "gone" } | { kind: "unreachable" }

/**
 * Which of `servers` serves the session. opencode's servers on one machine
 * read one session store, so one of the first `trusted` (service.json's and
 * the link's own) answering it has no such session is believed once no
 * server has it; a server riff only came across may keep another store, and
 * its "no" counts for nothing. With none of them answering it is unreachable.
 */
export async function locateSession(
  sessionID: string,
  servers: readonly OpencodeService[],
  options: LinkedSessionOptions = {},
  trusted = servers.length
): Promise<LocatedSession> {
  const probes = await Promise.all(servers.map((service) => probeSession(service, sessionID, options)))
  const found = probes.indexOf("exists")
  if (found >= 0) return { kind: "found", service: servers[found]! }
  return probes.slice(0, trusted).includes("gone") ? { kind: "gone" } : { kind: "unreachable" }
}

export interface ConnectLinkedOptions extends LinkedSessionOptions {
  /** Each change of whether the session's server answers, and `gone` once it says the session is no more. */
  onState?: (state: LinkState) => void
  retryMs?: number
  maxRetryMs?: number
  idleMs?: number
}

/**
 * The transport to the linked session, authenticated the way cardo is: the
 * password is only in opencode's service.json, never in cardo's answer. The
 * session is looked for on every server riff knows of, the link's own among
 * them, and looked for again on each reconnect. `gone` only when a server
 * answered that the session is not there; an unreachable server still gets a
 * transport, which keeps trying and says so through `onState`.
 */
export async function connectLinkedSession(link: CardoSession, options: ConnectLinkedOptions = {}): Promise<OpencodeTransport | "gone"> {
  const locate = async () =>
    locateSession(link.sessionID, await opencodeServers([link.service], options), options, knownServers([link.service], options.readService).length)
  const located = await locate()
  if (located.kind === "gone") return "gone"
  const service = located.kind === "found" ? located.service : (knownServers([link.service], options.readService)[0] ?? { url: link.service, password: "" })
  return connectOpencode({
    lead: link.sessionID,
    service,
    fetch: options.fetch,
    locate,
    unreachable: located.kind === "unreachable",
    onState: options.onState,
    retryMs: options.retryMs,
    maxRetryMs: options.maxRetryMs,
    idleMs: options.idleMs,
  })
}

interface ListedSession {
  id?: string
  parentID?: string | null
  title?: string
  time?: { archived?: number | null; updated?: number }
  location?: { directory?: string }
}

/** A session as the picker shows it: where it works, what it is called and when it last moved. */
export interface PickableSession extends CardoSession {
  title: string
  updated: number
}

const infoOf = (session: ListedSession, service: OpencodeService): PickableSession | null =>
  session.id && !session.parentID && !session.time?.archived && session.location?.directory
    ? {
        sessionID: session.id,
        directory: session.location.directory,
        service: service.url,
        title: session.title ?? "",
        updated: session.time?.updated ?? 0,
      }
    : null

export interface ServerListOptions extends LinkedSessionOptions {
  /** Servers to ask beside service.json's, such as a stored link's. */
  urls?: readonly string[]
}

async function getJson(service: OpencodeService, path: string, options: LinkedSessionOptions): Promise<unknown> {
  try {
    const response = await fetchOf(options)(`${baseOf(service)}${path}`, {
      headers: { authorization: basicAuth(service) },
      signal: AbortSignal.timeout(options.probeTimeoutMs ?? 2000),
    })
    if (!response.ok) return null
    return ((await response.json()) as { data?: unknown }).data
  } catch {
    return null
  }
}

/** The session if a server riff knows has it as a top-level session, not archived; else null. */
export async function sessionInfo(sessionID: string, options: ServerListOptions = {}): Promise<PickableSession | null> {
  for (const service of await opencodeServers(options.urls ?? [], options)) {
    const data = await getJson(service, `/api/session/${encodeURIComponent(sessionID)}`, options)
    const info = data && typeof data === "object" ? infoOf(data as ListedSession, service) : null
    if (info) return info
  }
  return null
}

/** Whether `directory` is `root` or lies inside it. */
export function isWithin(directory: string, root: string): boolean {
  const base = root.replace(/\/+$/, "")
  return directory === base || directory.startsWith(`${base}/`)
}

/** How many sessions the local picker offers at most. */
export const PICKER_LIMIT = 15
/** How many of a server's latest top-level sessions are searched for ones under the roots. */
const RECENT_SCAN = 200

/**
 * The directory with its symlinks resolved, so a session opencode keeps under
 * macOS's `/tmp` is found from riff's `/private/tmp`; as given, without a
 * trailing slash, where it does not exist here.
 */
function canonicalDirectory(directory: string): string {
  try {
    return realpathSync(directory)
  } catch {
    return directory.replace(/\/+$/, "") || "/"
  }
}

/**
 * The latest top-level sessions, not archived, working in any of the `given` roots or
 * a directory inside one, from every server riff knows of, newest first.
 * opencode filters by an exact directory only, so each root is asked for by
 * name and the server's latest sessions are searched for the ones below it.
 */
export async function directorySessions(given: readonly string[], limit = PICKER_LIMIT, options: ServerListOptions = {}): Promise<PickableSession[]> {
  if (given.length === 0) return []
  const canonicalRoots = given.map(canonicalDirectory)
  const roots = [...new Set([...given, ...canonicalRoots])]
  const servers = await opencodeServers(options.urls ?? [], options)
  const listed = await Promise.all(
    servers.flatMap((service) => {
      const query = "order=desc&parentID=null&archived=false"
      const paths = [`/api/session?limit=${RECENT_SCAN}&${query}`, ...roots.map((root) => `/api/session?limit=${limit}&${query}&directory=${encodeURIComponent(root)}`)]
      return paths.map(async (path) => {
        const data = await getJson(service, path, options)
        return Array.isArray(data) ? (data as ListedSession[]).map((session) => infoOf(session, service)) : []
      })
    })
  )
  const byId = new Map<string, PickableSession>()
  for (const info of listed.flat()) {
    if (!info || byId.has(info.sessionID)) continue
    const directory = canonicalDirectory(info.directory)
    if (canonicalRoots.some((root) => isWithin(directory, root))) byId.set(info.sessionID, info)
  }
  return [...byId.values()].sort((a, b) => b.updated - a.updated).slice(0, limit)
}

export interface CreateSessionOptions {
  readService?: () => OpencodeService | null
  fetch?: Fetch
}

/**
 * A new top-level session in `directory` on the server service.json names,
 * the one cardo watches and riff links to. Rejects with the reason when
 * there is no server or it refuses.
 */
export async function createSession(
  directory: string,
  title: string,
  options: CreateSessionOptions = {}
): Promise<CardoSession> {
  const service = (options.readService ?? readService)()
  if (!service) throw new Error("no opencode service running (no service.json)")
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const base = service.url.replace(/\/$/, "")
  const response = await doFetch(`${base}/api/session`, {
    method: "POST",
    headers: { authorization: basicAuth(service), "content-type": "application/json" },
    body: JSON.stringify({ title, location: { directory } }),
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`opencode POST /api/session: ${response.status} ${await response.text()}`)
  const created = (await response.json()) as { data?: { id?: string } }
  const sessionID = created.data?.id
  if (!sessionID) throw new Error("opencode created no session")
  return { sessionID, directory, service: service.url }
}

export interface ServerTransportOptions {
  lead: string
  service: OpencodeService
  fetch?: Fetch
  /** First wait before reconnecting a dropped stream; doubles up to `maxRetryMs`. */
  retryMs?: number
  maxRetryMs?: number
  /** A stream silent this long is taken for dead and reconnected; opencode's heartbeat comes every 15 seconds. */
  idleMs?: number
  /** Where the lead is served now, asked before each reconnect: service.json read again, the other servers probed. */
  locate?: () => Promise<LocatedSession>
  /** The server did not answer when the transport was made: it is located before the first stream. */
  unreachable?: boolean
  onState?: (state: LinkState) => void
}

/** Whether the lead's server answers; `gone` once it said the session is no more, after which the transport stops. */
export type LinkState = "reachable" | "unreachable" | "gone"

/** Three missed heartbeats. */
const IDLE_MS = 45_000
/** A request other than the stream that takes longer is a server that will not answer. */
const REQUEST_TIMEOUT_MS = 15_000

export function connectOpencode(options: ServerTransportOptions): OpencodeTransport {
  const { lead } = options
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  let service = options.service
  const tracker = createTracker(lead)
  const listeners = new Set<(event: OpencodeEvent) => void>()
  const abort = new AbortController()
  let closed = false
  let state: LinkState = options.unreachable ? "unreachable" : "reachable"
  /** The stream's own abort, so a stall or a move to another server ends just that attempt. */
  let attempt: AbortController | null = null

  function setState(next: LinkState) {
    if (next === state || closed) return
    state = next
    options.onState?.(next)
  }

  /** The lead found on another server (opencode restarted on a new port): requests go there, and the stream follows. */
  function moveTo(next: OpencodeService) {
    if (next.url === service.url && next.password === service.password) return
    service = next
    attempt?.abort()
    wake?.()
  }
  /** Ends the stream's wait before its next attempt. */
  let wake: (() => void) | null = null

  function emit(events: OpencodeEvent[]) {
    for (const event of events) for (const listener of [...listeners]) listener(event)
  }

  async function request(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = { authorization: basicAuth(service) }
    if (body !== undefined) headers["content-type"] = "application/json"
    return doFetch(baseOf(service) + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ?? AbortSignal.any([abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    })
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await request(method, path, body)
    if (!response.ok) {
      throw new Error(`opencode ${method} ${path.split("?")[0]}: ${response.status} ${await response.text()}`)
    }
    return (await response.json()) as T
  }

  async function prompt(text: string, metadata?: Record<string, unknown>): Promise<string | null> {
    // queue, not steer: a thread waits for the lead's current work rather
    // than cutting into it.
    const sent = await json<{ data?: { id?: string } }>("POST", `/api/session/${lead}/prompt`, {
      text,
      delivery: "queue",
      ...(metadata ? { metadata } : {}),
    })
    return sent.data?.id ?? null
  }

  /**
   * After (re)connecting, and for threads followed after a restart: the
   * children as listed and running, and the lead's own messages and inbox,
   * which say what became of riff's prompts while no riff was listening.
   */
  async function reconcile() {
    const [listed, active] = await Promise.all([
      json<{ data: SessionInfo[] }>("GET", `/api/session?parentID=${lead}&limit=200`),
      json<{ data: Record<string, unknown> }>("GET", `/api/session/active`),
    ])
    const running = new Set(Object.keys(active.data))
    const reconciled = tracker.reconcile(listed.data, running)
    emit(reconciled.events)
    for (const end of reconciled.missed) emit(await finishMissed(end))
    if (tracker.recovering().length === 0) return
    const [messages, inbox] = await Promise.all([
      leadMessagesSince(tracker.recoverSince()),
      json<{ data: unknown }>("GET", `/api/session/${lead}/inbox`).catch(() => ({ data: [] })),
    ])
    const recovered = tracker.recover(messages, listed.data, running, JSON.stringify(inbox.data ?? []))
    emit(recovered.events)
    for (const end of recovered.missed) emit(await finishMissed(end))
  }

  /**
   * The lead's messages, oldest first, paged back until one is no newer than
   * `since` (ms), so a prompt a busy lead buried under later turns is still
   * found. Without `since` one page is read.
   */
  async function leadMessagesSince(since: number | undefined): Promise<LeadMessage[]> {
    type Page = { data: LeadMessage[]; cursor?: { next?: string | null } | null }
    const pages: LeadMessage[][] = []
    let page = await json<Page>("GET", `/api/session/${lead}/message?order=desc&limit=${RECOVER_PAGE}`)
    for (let read = 1; ; read++) {
      pages.push(page.data)
      const oldest = page.data.at(-1)?.time?.created
      const next = page.cursor?.next
      const reached = since === undefined || oldest === undefined || oldest <= since
      if (reached || !next || page.data.length < RECOVER_PAGE || read >= RECOVER_PAGES) break
      page = await json<Page>("GET", `/api/session/${lead}/message?limit=${RECOVER_PAGE}&cursor=${encodeURIComponent(next)}`)
    }
    return pages.flat().reverse()
  }

  let connected = false
  let syncing: Promise<void> | null = null
  /** One reconcile at a time; a follow while one runs is read by the next. */
  function sync() {
    if (!connected || closed) return
    const next = (syncing ?? Promise.resolve()).then(() => reconcile()).catch(() => {})
    syncing = next
    void next.then(() => {
      if (syncing === next) syncing = null
    })
  }

  async function finishMissed(end: MissedEnd): Promise<OpencodeEvent[]> {
    const [messages, diff] = await Promise.all([
      json<{ data: { content?: { type: string; text?: string }[] }[] }>(
        "GET",
        `/api/session/${end.childId}/message?type=assistant&order=desc&limit=20`
      ),
      json<{ data: unknown[] }>("GET", `/api/session/${end.childId}/diff`).catch(() => ({ data: [] })),
    ])
    const withText = messages.data.find((m) => m.content?.some((c) => c.type === "text" && c.text))
    const text = (withText?.content ?? [])
      .filter((c) => c.type === "text" && c.text)
      .map((c) => c.text)
      .join("\n\n")
      .trim()
    return tracker.finishMissed(end.childId, end.outcome, text, diff.data.length, end.threads)
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        abort.signal.removeEventListener("abort", done)
        if (wake === done) wake = null
        resolve()
      }
      wake = done
      const timer = setTimeout(done, ms)
      abort.signal.addEventListener("abort", done)
    })
  }

  /** Where the lead is served now; false when no server answers, or the session is gone (and the transport stops). */
  async function relocate(): Promise<boolean> {
    if (!options.locate) return true
    const located = await options.locate().catch((): LocatedSession => ({ kind: "unreachable" }))
    if (closed) return false
    if (located.kind === "gone") {
      setState("gone")
      closed = true
      abort.abort()
      return false
    }
    if (located.kind === "unreachable") {
      setState("unreachable")
      return false
    }
    moveTo(located.service)
    return true
  }

  async function stream() {
    const first = options.retryMs ?? 1000
    const max = options.maxRetryMs ?? 30_000
    const idleMs = options.idleMs ?? IDLE_MS
    let delay = first
    let located = !options.unreachable
    while (!closed) {
      if (!located) located = await relocate()
      if (closed) return
      if (located) {
        const current = new AbortController()
        attempt = current
        const stop = () => current.abort()
        abort.signal.addEventListener("abort", stop)
        let answered = false
        try {
          const response = await request("GET", "/api/event", undefined, current.signal)
          if (response.ok && response.body) {
            for await (const frame of sseFrames(untilIdle(response.body, idleMs, stop))) {
              const event = frame as ServerEvent
              if (event.type === "server.connected") {
                answered = true
                delay = first
                connected = true
                setState("reachable")
                // Events are not replayed after a drop: what happened meanwhile
                // is read back from the session list.
                sync()
                continue
              }
              emit(tracker.apply(event))
            }
          }
        } catch {
          // A dropped, stalled or refused stream is retried below.
        } finally {
          abort.signal.removeEventListener("abort", stop)
          current.abort()
          if (attempt === current) attempt = null
        }
        if (closed) return
        // Without a way to look elsewhere, a stream that never got through is all there is to go by.
        if (!answered && !options.locate) setState("unreachable")
        // The next attempt reads service.json again: opencode may have come back on another port.
        located = false
      }
      await wait(delay)
      delay = Math.min(delay * 2, max)
    }
  }

  void stream()

  /** The lead on the server in use, or wherever it is served now when that one does not answer. */
  async function probe(sessionId: string): Promise<SessionProbe> {
    const here = await probeSession(service, sessionId, { fetch: options.fetch })
    if (here !== "unreachable" || sessionId !== lead || !options.locate) return here
    const located = await options.locate().catch((): LocatedSession => ({ kind: "unreachable" }))
    if (located.kind !== "found") return located.kind
    moveTo(located.service)
    return "exists"
  }

  return {
    async exists(sessionId) {
      return (await probe(sessionId)) === "exists"
    },

    probe,

    state: () => state,

    async send(threadId, text) {
      const inboxId = await prompt(text, { riffThreadId: threadId })
      emit(tracker.sent(threadId, inboxId))
    },

    async sendLead(text) {
      await prompt(text)
    },

    follow(threadId, options) {
      emit(tracker.follow(threadId, options))
      if (tracker.recovering().includes(threadId)) sync()
    },

    async interrupt(threadId) {
      const child = tracker.running(threadId) ? tracker.childOf(threadId) : null
      const inboxId = tracker.queuedInbox(threadId)
      if (child) await json("POST", `/api/session/${child}/interrupt`).catch(() => {})
      if (inboxId) await request("DELETE", `/api/session/${lead}/inbox/${inboxId}`).catch(() => {})
      // Stopped whatever the server says: a run that never answers the interrupt must not leave the thread spinning.
      emit(tracker.drop(threadId, !child && tracker.waiting(threadId) ? NOT_STARTED : STOPPED))
    },

    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    close() {
      closed = true
      listeners.clear()
      abort.abort()
    },
  }
}
