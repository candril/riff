import { describe, test, expect } from "bun:test"
import { gatherCandidates, type CandidateDeps } from "./session-candidates"
import type { SessionCandidate } from "../../providers/opencode/cardo"
import type { PickableSession } from "../../providers/opencode/transport-server"

const PR = "https://github.com/owner/repo/pull/12"
const SERVICE = "http://127.0.0.1:4096"

const cardoSays = (sessionID: string, over: Partial<SessionCandidate> = {}): SessionCandidate => ({
  sessionID,
  directory: `/cardo/${sessionID}`,
  service: SERVICE,
  title: `cardo ${sessionID}`,
  updated: 1,
  reasons: ["mentioned"],
  ...over,
})

const live = (sessionID: string, over: Partial<PickableSession> = {}): PickableSession =>
  ({ sessionID, directory: `/live/${sessionID}`, service: SERVICE, title: `live ${sessionID}`, updated: 100, ...over })

function deps(over: Partial<CandidateDeps>): CandidateDeps {
  return {
    cardo: async () => ({ candidates: [], checkouts: [] }),
    info: async () => null,
    inDirectory: async () => [],
    ...over,
  }
}

describe("gatherCandidates for a PR", () => {
  test("keeps cardo's order and reasons, takes directory, title and activity from the server", async () => {
    const found = await gatherCandidates(
      { prUrl: PR },
      deps({
        cardo: async () => ({ candidates: [cardoSays("a", { reasons: ["branch"] }), cardoSays("b")], checkouts: ["/work/pr"] }),
        info: async (id) => live(id),
      })
    )
    expect(found.checkouts).toEqual(["/work/pr"])
    expect(found.candidates.map((c) => [c.sessionID, c.directory, c.title, c.updated, c.reasons])).toEqual([
      ["a", "/live/a", "live a", 100, ["branch"]],
      ["b", "/live/b", "live b", 100, ["mentioned"]],
    ])
  })

  test("drops a session the server no longer has, or cannot be asked about", async () => {
    const found = await gatherCandidates(
      { prUrl: PR },
      deps({
        cardo: async () => ({ candidates: [cardoSays("gone"), cardoSays("here"), cardoSays("broken")], checkouts: [] }),
        info: async (id) => (id === "here" ? live(id) : id === "broken" ? Promise.reject(new Error("down")) : null),
      })
    )
    expect(found.candidates.map((c) => c.sessionID)).toEqual(["here"])
  })

  test("keeps cardo's title and activity where the server has none", async () => {
    const found = await gatherCandidates(
      { prUrl: PR },
      deps({ cardo: async () => ({ candidates: [cardoSays("a")], checkouts: [] }), info: async (id) => live(id, { title: "", updated: 0 }) })
    )
    expect(found.candidates[0]).toMatchObject({ title: "cardo a", updated: 1 })
  })

  test("cardo failing is nothing to offer", async () => {
    const found = await gatherCandidates({ prUrl: PR }, deps({ cardo: async () => Promise.reject(new Error("no cardo")) }))
    expect(found).toEqual({ candidates: [], checkouts: [] })
  })
})

describe("gatherCandidates for local changes", () => {
  test("offers the checkout's sessions and the checkout for a new one, never asking cardo", async () => {
    let askedCardo = false
    const found = await gatherCandidates(
      { directory: "/work/repo" },
      deps({
        cardo: async () => {
          askedCardo = true
          return { candidates: [], checkouts: [] }
        },
        inDirectory: async (directory) => [live("x", { directory }), live("y", { directory })],
      })
    )
    expect(askedCardo).toBe(false)
    expect(found.checkouts).toEqual(["/work/repo"])
    expect(found.candidates.map((c) => [c.sessionID, c.directory, c.reasons])).toEqual([
      ["x", "/work/repo", ["directory"]],
      ["y", "/work/repo", ["directory"]],
    ])
  })

  test("an unreachable server is no sessions, still the checkout", async () => {
    const found = await gatherCandidates({ directory: "/work/repo" }, deps({ inDirectory: async () => Promise.reject(new Error("down")) }))
    expect(found).toEqual({ candidates: [], checkouts: ["/work/repo"] })
  })
})
