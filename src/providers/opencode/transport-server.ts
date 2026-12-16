/**
 * The opencode transport against a running opencode server (2.4, the API in
 * its own `/openapi.json`; the SDK on disk is older and differs).
 */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { CardoSession } from "./cardo"
import type { OpencodeEvent, OpencodeTransport } from "./transport"
import { STOPPED } from "../../features/agent-threads/types"
import { createTracker, NOT_STARTED, type LeadMessage, type MissedEnd, type ServerEvent, type SessionInfo } from "./transport-tracker"
import { sseFrames } from "./transport-sse"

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
}

/**
 * The transport to the session cardo linked, authenticated the way cardo is:
 * the password is only in opencode's service.json, never in cardo's answer.
 * The server is the one service.json names rather than `link.service`, since
 * that is the server the password belongs to; cardo read its url from the
 * same file. Before any stream opens, one read of the session proves the
 * password and the session: a missing file, a refused or failed request, a
 * 401 or a gone session all mean no opencode.
 */
export async function connectLinkedSession(
  link: CardoSession,
  options: LinkedSessionOptions = {}
): Promise<OpencodeTransport | null> {
  const service = (options.readService ?? readService)()
  if (!service) return null
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const base = service.url.replace(/\/$/, "")
  try {
    const response = await doFetch(`${base}/api/session/${encodeURIComponent(link.sessionID)}`, {
      headers: { authorization: basicAuth(service) },
      signal: AbortSignal.timeout(options.probeTimeoutMs ?? 2000),
    })
    if (!response.ok) return null
    const info = (await response.json()) as { data?: { time?: { archived?: number | null } } }
    if (!info.data || info.data.time?.archived) return null
  } catch {
    return null
  }
  return connectOpencode({ lead: link.sessionID, service, fetch: options.fetch })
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

async function getJson(path: string, options: LinkedSessionOptions): Promise<{ service: OpencodeService; data: unknown } | null> {
  const service = (options.readService ?? readService)()
  if (!service) return null
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const base = service.url.replace(/\/$/, "")
  try {
    const response = await doFetch(`${base}${path}`, {
      headers: { authorization: basicAuth(service) },
      signal: AbortSignal.timeout(options.probeTimeoutMs ?? 2000),
    })
    if (!response.ok) return null
    return { service, data: ((await response.json()) as { data?: unknown }).data }
  } catch {
    return null
  }
}

/** The session if opencode still has it as a top-level session, not archived; else null. */
export async function sessionInfo(sessionID: string, options: LinkedSessionOptions = {}): Promise<PickableSession | null> {
  const got = await getJson(`/api/session/${encodeURIComponent(sessionID)}`, options)
  return got && got.data && typeof got.data === "object" ? infoOf(got.data as ListedSession, got.service) : null
}

/** The latest top-level sessions opencode has in `directory`, not archived, newest first. */
export async function directorySessions(directory: string, limit = 5, options: LinkedSessionOptions = {}): Promise<PickableSession[]> {
  const query = `limit=${limit}&order=desc&parentID=null&archived=false&directory=${encodeURIComponent(directory)}`
  const got = await getJson(`/api/session?${query}`, options)
  if (!got || !Array.isArray(got.data)) return []
  return (got.data as ListedSession[])
    .map((session) => infoOf(session, got.service))
    .filter((info): info is PickableSession => info !== null && info.directory === directory)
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
}

export function connectOpencode(options: ServerTransportOptions): OpencodeTransport {
  const { lead, service } = options
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const auth = basicAuth(service)
  const base = service.url.replace(/\/$/, "")
  const tracker = createTracker(lead)
  const listeners = new Set<(event: OpencodeEvent) => void>()
  const abort = new AbortController()
  let closed = false

  function emit(events: OpencodeEvent[]) {
    for (const event of events) for (const listener of [...listeners]) listener(event)
  }

  async function request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { authorization: auth }
    if (body !== undefined) headers["content-type"] = "application/json"
    return doFetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: abort.signal,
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
      const timer = setTimeout(resolve, ms)
      abort.signal.addEventListener("abort", () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  async function stream() {
    const first = options.retryMs ?? 1000
    const max = options.maxRetryMs ?? 30_000
    let delay = first
    while (!closed) {
      try {
        const response = await request("GET", "/api/event")
        if (response.ok && response.body) {
          for await (const frame of sseFrames(response.body)) {
            const event = frame as ServerEvent
            if (event.type === "server.connected") {
              delay = first
              connected = true
              // Events are not replayed after a drop: what happened meanwhile
              // is read back from the session list.
              sync()
              continue
            }
            emit(tracker.apply(event))
          }
        }
      } catch {
        // A dropped or refused stream is retried below.
      }
      if (closed) return
      await wait(delay)
      delay = Math.min(delay * 2, max)
    }
  }

  void stream()

  return {
    async exists(sessionId) {
      try {
        const response = await request("GET", `/api/session/${sessionId}`)
        if (!response.ok) return false
        const info = (await response.json()) as { data?: { time?: { archived?: number | null } } }
        return !info.data?.time?.archived
      } catch {
        return false
      }
    },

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
