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

function setup(stored: CardoSession | null, connects = true) {
  const transports: FakeTransport[] = []
  const saved: CardoSession[] = []
  const cleared: string[] = []
  const linked: Array<string | null> = []
  let chosen = stored
  let stopped = 0
  const link = createOpencodeLink({
    load: async () => chosen,
    connect: async (session) => {
      if (!connects) return null
      const transport = createFakeTransport([session.sessionID])
      transports.push(transport)
      return transport
    },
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
  return { link, transports, saved, cleared, linked, stopped: () => stopped }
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

test("a stored session opencode no longer serves is forgotten", async () => {
  const { link, cleared, linked } = setup(SESSION, false)
  await link.restore(SOURCE)
  expect(linked).toEqual([null])
  expect(cleared).toEqual([SOURCE])
  expect(link.transport()).toBeNull()
})

test("a refresh with the same choice keeps the connection", async () => {
  const { link, transports, stopped } = setup(SESSION)
  await link.restore(SOURCE)
  await link.restore(SOURCE)
  expect(transports).toHaveLength(1)
  expect(stopped()).toBe(0)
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
  const { link, saved, linked } = setup(null, false)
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
