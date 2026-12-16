import { expect, test } from "bun:test"
import type { CardoSession } from "../../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../../providers/opencode/fake-transport"
import { createOpencodeLink, followOptions } from "./link"
import type { AgentThread } from "./types"

const SESSION: CardoSession = { sessionID: "ses_lead", directory: "/repo", service: "http://127.0.0.1:4096" }
const OTHER: CardoSession = { ...SESSION, sessionID: "ses_other" }
const SOURCE = "gh:owner/repo#1"

const thread = (id: string, state: AgentThread["state"]): AgentThread => ({
  id,
  anchor: null,
  resolved: false,
  state,
  summary: null,
  messages: [],
})

/** What a connect finds: the session served, a server saying it is gone, or no server to try. */
type Outcome = "served" | "gone" | "none"

function setup(stored: CardoSession | null, outcome: Outcome | (() => Outcome) = "served") {
  const transports: FakeTransport[] = []
  const saved: CardoSession[] = []
  const cleared: string[] = []
  const linked: Array<string | null> = []
  const reachability: boolean[] = []
  const warned: string[] = []
  let chosen = stored
  let stopped = 0
  let connects = 0
  const link = createOpencodeLink({
    load: async () => chosen,
    connect: async (session) => {
      connects++
      const found = typeof outcome === "function" ? outcome() : outcome
      if (found === "gone") return "gone"
      if (found === "none") return null
      const transport = createFakeTransport([session.sessionID])
      transports.push(transport)
      return transport
    },
    reachability: (reachable) => void reachability.push(reachable),
    warn: (message) => void warned.push(message),
    retryMs: 5,
    save: async (_source, session) => {
      saved.push(session)
      chosen = session
    },
    clear: async (source) => {
      cleared.push(source)
      chosen = null
    },
    setLinkedSession: (id) => void linked.push(id),
    threads: () => [thread("a", "working"), thread("b", "done"), thread("c", "queued")],
    follow: () => () => void stopped++,
  })
  return { link, transports, saved, cleared, linked, reachability, warned, stopped: () => stopped, connects: () => connects }
}

async function eventually(check: () => void) {
  for (let waited = 0; ; waited += 5) {
    try {
      return check()
    } catch (error) {
      if (waited >= 2000) throw error
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

test("the stored choice opencode still serves is linked again, and its threads in flight followed", async () => {
  const { link, transports, saved, linked } = setup(SESSION)
  await link.restore(SOURCE)
  expect(linked).toEqual(["ses_lead"])
  expect(saved).toEqual([])
  expect(link.transport()).toBe(transports[0]!)
  expect(link.sessionID()).toBe("ses_lead")
  expect(transports[0]!.followed).toEqual(["a", "c"])
})

test("a thread whose last message is opencode's is followed as answered; else from the reviewer's last message", () => {
  const you = { author: "you" as const, at: "2026-12-16T14:46:05.197Z", body: "/oc do we even need the intermediate state here?" }
  const reply = { author: "opencode" as const, at: "2026-12-16T14:46:24.045Z", body: "No. Dropped InternetContractState and the policy. Want me to push?" }
  expect(followOptions({ messages: [you, reply] })).toEqual({ answered: true })
  expect(followOptions({ messages: [you] })).toEqual({ answered: false, since: Date.parse(you.at) })
  expect(followOptions({ messages: [reply, you, { ...reply, author: "riff" }] })).toEqual({ answered: false, since: Date.parse(you.at) })
  expect(followOptions({ messages: [] })).toEqual({ answered: false })
})

test("nothing stored is nothing linked, and nothing is looked up or saved", async () => {
  const { link, transports, saved, linked } = setup(null)
  await link.restore(SOURCE)
  expect(linked).toEqual([null])
  expect(transports).toHaveLength(0)
  expect(saved).toEqual([])
})

test("a stored session a server says is gone is forgotten", async () => {
  const { link, cleared, linked } = setup(SESSION, "gone")
  await link.restore(SOURCE)
  expect(linked).toEqual([null])
  expect(cleared).toEqual([SOURCE])
  expect(link.transport()).toBeNull()
  expect(link.sessionID()).toBeNull()
})

test("a stored session with no server to try stays linked by id, is reported unreachable and tried again", async () => {
  let outcome: Outcome = "none"
  const { link, cleared, linked, reachability, transports, connects } = setup(SESSION, () => outcome)
  await link.restore(SOURCE)
  expect(cleared).toEqual([])
  expect(linked).toEqual(["ses_lead"])
  expect(link.sessionID()).toBe("ses_lead")
  expect(link.transport()).toBeNull()
  expect(link.reachable()).toBe(false)
  expect(reachability).toEqual([false])

  await eventually(() => expect(connects()).toBeGreaterThanOrEqual(2))
  outcome = "served"
  await eventually(() => expect(link.transport()).toBe(transports[0]!))
  expect(link.reachable()).toBe(true)
  expect(reachability).toEqual([false, true])
  expect(cleared).toEqual([])
  link.close()
})

test("a transport that reports its session gone forgets the choice; unreachable and back are reported", async () => {
  let report: ((state: "reachable" | "unreachable" | "gone") => void) | undefined
  const cleared: string[] = []
  const reachability: boolean[] = []
  const linked: Array<string | null> = []
  const link = createOpencodeLink({
    load: async () => SESSION,
    connect: async (session, onState) => {
      report = onState
      return createFakeTransport([session.sessionID])
    },
    clear: async (source) => void cleared.push(source),
    reachability: (reachable) => void reachability.push(reachable),
    setLinkedSession: (id) => void linked.push(id),
    threads: () => [],
    follow: () => () => {},
  })
  await link.restore(SOURCE)
  report!("unreachable")
  report!("reachable")
  expect(reachability).toEqual([false, true])
  expect(link.sessionID()).toBe("ses_lead")
  report!("gone")
  await eventually(() => expect(cleared).toEqual([SOURCE]))
  expect(link.sessionID()).toBeNull()
  expect(linked.at(-1)).toBeNull()
})

test("a refresh with the same choice connects afresh, so a server on a new port is found", async () => {
  const { link, transports, stopped } = setup(SESSION)
  await link.restore(SOURCE)
  await link.restore(SOURCE)
  expect(transports).toHaveLength(2)
  expect(transports[0]!.closed).toBe(true)
  expect(stopped()).toBe(1)
  expect(link.transport()).toBe(transports[1]!)
})

test("a choice that cannot be stored is still linked, and said", async () => {
  const warned: string[] = []
  const failing = createOpencodeLink({
    load: async () => null,
    connect: async (session) => createFakeTransport([session.sessionID]),
    save: async () => {
      throw new Error("disk full")
    },
    warn: (message) => void warned.push(message),
    setLinkedSession: () => {},
    threads: () => [],
    follow: () => () => {},
  })
  expect(await failing.choose(SOURCE, OTHER)).toBe(true)
  expect(failing.sessionID()).toBe("ses_other")
  expect(warned).toEqual(["could not keep the opencode session for this review: disk full"])
})

test("choose links and stores the session, replacing the one before", async () => {
  const { link, transports, saved, linked, stopped } = setup(SESSION)
  await link.restore(SOURCE)
  expect(await link.choose(SOURCE, OTHER)).toBe(true)
  expect(saved).toEqual([OTHER])
  expect(linked).toEqual(["ses_lead", "ses_other"])
  expect(transports[0]!.closed).toBe(true)
  expect(stopped()).toBe(1)
  expect(link.transport()).toBe(transports[1]!)
})

test("choose of a session that cannot be reached stores nothing and keeps the link as it was", async () => {
  const { link, saved, linked } = setup(null, "none")
  expect(await link.choose(SOURCE, OTHER)).toBe(false)
  expect(saved).toEqual([])
  expect(linked).toEqual([])
})

test("forget unlinks and clears the choice; close only unlinks", async () => {
  const { link, transports, cleared, linked } = setup(SESSION)
  await link.restore(SOURCE)
  await link.forget(SOURCE)
  expect(transports[0]!.closed).toBe(true)
  expect(cleared).toEqual([SOURCE])
  expect(linked.at(-1)).toBeNull()

  const other = setup(SESSION)
  await other.link.restore(SOURCE)
  other.link.close()
  expect(other.transports[0]!.closed).toBe(true)
  expect(other.cleared).toEqual([])
})
