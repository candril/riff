import { expect, test } from "bun:test"
import type { CardoSession } from "../../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../../providers/opencode/fake-transport"
import { createOpencodeLink } from "./link"
import type { AgentThread } from "./types"

const SESSION: CardoSession = { sessionID: "ses_lead", directory: "/repo", service: "http://127.0.0.1:4096" }
const PR = "https://github.com/owner/repo/pull/1"

const thread = (id: string, state: AgentThread["state"]): AgentThread => ({
  id,
  anchor: null,
  resolved: false,
  state,
  summary: null,
  messages: [],
})

function setup(found: CardoSession | null, connects = true) {
  const transports: FakeTransport[] = []
  const saved: CardoSession[] = []
  const linked: Array<string | null> = []
  let stopped = 0
  const lookups: string[] = []
  const link = createOpencodeLink({
    lookup: async (url) => {
      lookups.push(url)
      return found
    },
    connect: async () => {
      if (!connects) return null
      const transport = createFakeTransport([SESSION.sessionID])
      transports.push(transport)
      return transport
    },
    save: async (_source, session) => void saved.push(session),
    setLinkedSession: (id) => void linked.push(id),
    threads: () => [thread("a", "working"), thread("b", "done"), thread("c", "queued")],
    follow: () => () => void stopped++,
  })
  return { link, transports, saved, linked, lookups, stopped: () => stopped }
}

test("a session cardo names and opencode serves is linked, saved and its threads in flight followed again", async () => {
  const { link, transports, saved, linked } = setup(SESSION)
  await link.relink("gh:owner/repo#1", PR)
  expect(linked).toEqual(["ses_lead"])
  expect(saved).toEqual([SESSION])
  expect(link.transport()).toBe(transports[0]!)
  expect(transports[0]!.followed).toEqual(["a", "c"])
})

test("no session from cardo, or none opencode serves: nothing linked and nothing saved", async () => {
  for (const [found, connects] of [[null, true], [SESSION, false]] as const) {
    const { link, saved, linked } = setup(found, connects)
    await link.relink("gh:owner/repo#1", PR)
    expect(linked).toEqual([null])
    expect(saved).toEqual([])
    expect(link.transport()).toBeNull()
  }
})

test("a refresh naming the same session keeps the connection", async () => {
  const { link, transports, stopped } = setup(SESSION)
  await link.relink("gh:owner/repo#1", PR)
  await link.relink("gh:owner/repo#1", PR)
  expect(transports).toHaveLength(1)
  expect(stopped()).toBe(0)
})

test("no PR is no lookup; closing drops the stream", async () => {
  const { link, transports, lookups, linked, stopped } = setup(SESSION)
  await link.relink("gh:owner/repo#1", PR)
  link.close()
  expect(transports[0]!.closed).toBe(true)
  expect(stopped()).toBe(1)
  await link.relink("local", null)
  expect(lookups).toEqual([PR])
  expect(linked.at(-1)).toBeNull()
})
