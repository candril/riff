import { describe, expect, test } from "bun:test"
import { checkoutRevset, findPrCheckouts, parseWorkingCopies, parseWorkspaceRoots, type PrCheckoutDeps } from "./pr-checkouts"
import type { ExecOutcome } from "./start-session"

// isomorph#13443 as the reader's machine had it: the frontend checkout carries the head, the backend one does not.
const PR = { owner: "DigitecGalaxus", repo: "isomorph", headRef: "feature/abocados/OSA-64956-internet-overview", fork: null }
const CLONE = "/Users/stefan/Development/isomorph"
const WORKSPACES = [
  "default\t/Users/stefan/Development/isomorph",
  "OSA-64590_flow-maintenance\t/Users/stefan/Development/agents/OSA-64590_flow-maintenance",
  "OSA-64956_internet-overview-fe\t/Users/stefan/Development/agents/OSA-64956_internet-overview-fe",
  "",
].join("\n")

const ok = (stdout: string): ExecOutcome => ({ code: 0, stdout, stderr: "" })

function deps(onHead: ExecOutcome, over: Partial<PrCheckoutDeps> = {}) {
  const ran: { argv: string[]; cwd: string }[] = []
  const value: PrCheckoutDeps = {
    findClone: async () => CLONE,
    exec: async (argv, cwd) => {
      ran.push({ argv, cwd })
      return argv[1] === "workspace" ? ok(WORKSPACES) : onHead
    },
    ...over,
  }
  return { value, ran }
}

describe("findPrCheckouts", () => {
  test("the workspace whose @ or @- has the head branch, by its root", async () => {
    const { value, ran } = deps(ok("OSA-64956_internet-overview-fe@\n"))
    expect(await findPrCheckouts(PR, value)).toEqual(["/Users/stefan/Development/agents/OSA-64956_internet-overview-fe"])
    expect(ran.every((one) => one.cwd === CLONE && one.argv.includes("--ignore-working-copy"))).toBe(true)
    expect(ran[0]!.argv).toContain(checkoutRevset(PR.headRef))
  })

  test("two workspaces on one commit are both found, once each", async () => {
    const { value } = deps(ok("default@ OSA-64956_internet-overview-fe@\nOSA-64956_internet-overview-fe@\n"))
    expect(await findPrCheckouts(PR, value)).toEqual([
      "/Users/stefan/Development/isomorph",
      "/Users/stefan/Development/agents/OSA-64956_internet-overview-fe",
    ])
  })

  test("no clone, a fork, or jj failing is no checkouts", async () => {
    expect(await findPrCheckouts(PR, deps(ok(""), { findClone: async () => null }).value)).toEqual([])
    expect(await findPrCheckouts({ ...PR, fork: "someone/isomorph" }, deps(ok("default@\n")).value)).toEqual([])
    expect(await findPrCheckouts(PR, deps({ code: 1, stdout: "", stderr: "Error: Revision doesn't exist" }).value)).toEqual([])
  })
})

test("the revset quotes a branch with slashes and looks one commit above it", () => {
  expect(checkoutRevset("feat/a-b")).toBe(
    'working_copies() & ((bookmarks(exact:"feat/a-b") | remote_bookmarks(exact:"feat/a-b", exact:"origin")) | (bookmarks(exact:"feat/a-b") | remote_bookmarks(exact:"feat/a-b", exact:"origin"))+)'
  )
})

test("parsing jj's output", () => {
  expect(parseWorkingCopies("a@ b@\n\nc@\n")).toEqual(["a", "b", "c"])
  expect([...parseWorkspaceRoots("a\t/x\nbroken\n")]).toEqual([["a", "/x"]])
})
