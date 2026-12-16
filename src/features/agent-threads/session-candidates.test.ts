import { describe, test, expect } from "bun:test"
import { checkoutRoots, gatherCandidates, type CandidateDeps } from "./session-candidates"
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

  describe("isomorph#13443 as it was live", () => {
    const ISO = "https://github.com/DigitecGalaxus/isomorph/pull/13443"
    const head = { owner: "DigitecGalaxus", repo: "isomorph", headRef: "feature/abocados/OSA-64956-internet-overview", fork: null }
    const FE = "/Users/stefan/Development/agents/OSA-64956_internet-overview-fe"
    const createUser = cardoSays("ses_d80a3771dffeT43bS74DKFDkND", {
      directory: "/Users/stefan/Development/Dg.GalaxusAbos",
      title: "Create user with fiber contract (Confluence AAX guide)",
      updated: 1797440501763,
    })
    const overview = cardoSays("ses_d87687f46ffeYajIsyOYt0HoOH", {
      directory: "/Users/stefan/Development/agents/OSA-64956_internet-overview",
      title: "Internet Overview Agent",
      updated: 1797446847213,
    })
    const server = async (id: string) => [createUser, overview].find((one) => one.sessionID === id) ?? null

    test("cardo names the session that worked on it; the frontend checkout it pushed from is where a new one starts", async () => {
      const asked: string[] = []
      const found = await gatherCandidates(
        { prUrl: ISO, pr: head },
        deps({
          cardo: async () => ({ candidates: [overview, createUser], checkouts: [] }),
          info: server,
          prCheckouts: async (pr) => (pr.headRef === head.headRef ? [FE] : []),
          inDirectory: async (directory) => {
            asked.push(directory)
            return []
          },
        })
      )
      expect(found.candidates.map((c) => c.title)).toEqual(["Internet Overview Agent", "Create user with fiber contract (Confluence AAX guide)"])
      expect(found.checkouts).toEqual([FE])
      expect(asked).toEqual([FE])
    })

    test("a session in a checkout riff found and cardo did not is offered on the branch, once", async () => {
      const inFe = live("ses_fe", { directory: FE, title: "fe work" })
      const found = await gatherCandidates(
        { prUrl: ISO, pr: head },
        deps({
          cardo: async () => ({ candidates: [createUser, { ...overview, sessionID: "ses_fe" }], checkouts: [] }),
          info: async (id) => (id === "ses_fe" ? inFe : server(id)),
          prCheckouts: async () => [FE],
          inDirectory: async () => [inFe, live("ses_other", { directory: FE })],
        })
      )
      expect(found.candidates.map((c) => [c.sessionID, c.reasons])).toEqual([
        ["ses_d80a3771dffeT43bS74DKFDkND", ["mentioned"]],
        ["ses_fe", ["mentioned", "branch"]],
        ["ses_other", ["branch"]],
      ])
    })

    test("a checkout cardo already reported is not looked into again", async () => {
      let looked = false
      const found = await gatherCandidates(
        { prUrl: ISO, pr: head },
        deps({
          cardo: async () => ({ candidates: [], checkouts: [FE] }),
          prCheckouts: async () => [FE],
          inDirectory: async () => {
            looked = true
            return []
          },
        })
      )
      expect(looked).toBe(false)
      expect(found.checkouts).toEqual([FE])
    })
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

describe("checkoutRoots", () => {
  const run = (argv: string[], cwd: string) => {
    const proc = Bun.spawnSync(argv, { cwd, stdout: "ignore", stderr: "ignore" })
    if (proc.exitCode !== 0) throw new Error(`${argv.join(" ")} failed`)
  }

  test("every git worktree of the repo, the asking directory first; a plain directory alone", async () => {
    const { mkdtempSync, realpathSync } = await import("fs")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const root = realpathSync(mkdtempSync(join(tmpdir(), "riff-roots-")))
    const main = join(root, "main")
    run(["git", "init", "-q", main], root)
    run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x"], main)
    run(["git", "worktree", "add", "-q", join(root, "other")], main)
    expect(await checkoutRoots(main)).toEqual([main, join(root, "other")])
    expect(await checkoutRoots(join(root, "other"))).toEqual([join(root, "other"), main])

    const plain = join(root, "plain")
    run(["mkdir", plain], root)
    expect(await checkoutRoots(plain)).toEqual([plain])
  })

  test("every jj workspace of the repo", async () => {
    if (!Bun.which("jj")) return
    const { mkdtempSync, realpathSync } = await import("fs")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const root = realpathSync(mkdtempSync(join(tmpdir(), "riff-roots-jj-")))
    const main = join(root, "main")
    run(["jj", "git", "init", main], root)
    run(["jj", "workspace", "add", join(root, "ws")], main)
    expect((await checkoutRoots(main)).sort()).toEqual([main, join(root, "ws")].sort())
  })
})
