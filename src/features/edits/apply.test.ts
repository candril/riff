import { describe, expect, test } from "bun:test"
import { applyEdits, EDITS_COMMIT_MESSAGE, type ApplyDeps, type ApplyTarget, type PushPlan } from "./apply"
import type { ExecOutcome } from "../agent-threads/start-session"
import type { Edit } from "./types"
import { hashLines } from "../../utils/line-hash"

const CLONE = "/src/shop"
const WS = "/src/agents/shop-riff-edits"
const HEAD = "aaaa1111"
const REMOTE = 'remote_bookmarks(exact:"feat/x", exact:"origin")'
const LOCAL = 'bookmarks(exact:"feat/x")'

const target = (own: boolean): ApplyTarget => ({
  owner: "dg",
  repo: "shop",
  number: 7,
  url: "https://github.com/dg/shop/pull/7",
  headRef: "feat/x",
  fork: null,
  own,
})

function edit(id: string, startLine: number, before: string[], after: string[], path = "src/a.ts"): Edit {
  return {
    id,
    kind: "pending",
    path,
    base: HEAD,
    startLine,
    endLine: startLine + before.length - 1,
    before,
    after,
    beforeHash: hashLines(before),
    capture: "c",
    created: "2026-12-15T10:00:00Z",
    state: { kind: "pending" },
  }
}

const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })
const fail = (stderr: string): ExecOutcome => ({ code: 1, stdout: "", stderr })

interface FakeOptions {
  local?: string
  exists?: boolean
  emptyAfterAbsorb?: boolean
  push?: ExecOutcome
  yes?: boolean
  files?: Record<string, string>
}

function fake(options: FakeOptions = {}) {
  const calls: string[] = []
  const written: Record<string, string> = {}
  const plans: PushPlan[] = []
  const files: Record<string, string> = { [`${WS}/src/a.ts`]: "one\ntwo\nthree\n", ...options.files }
  const answers = (argv: string[]): ExecOutcome => {
    const cmd = argv.join(" ")
    if (cmd === "jj workspace root --name default") return ok(`${CLONE}\n`)
    if (cmd === `jj log --no-graph -r ${REMOTE} -T commit_id ++ "\\n"`) return ok(`${HEAD}\n`)
    if (cmd === `jj log --no-graph -r ${LOCAL} -T commit_id ++ "\\n"`) return ok(options.local === undefined ? `${HEAD}\n` : options.local)
    if (cmd.startsWith("jj op log")) return ok("op-before\n")
    if (cmd.startsWith("jj log --no-graph -r @ -T empty")) return ok(options.emptyAfterAbsorb ? "true\n" : "false\n")
    if (cmd.startsWith(`jj log --no-graph -r ${REMOTE}..${LOCAL}`)) {
      return ok(options.emptyAfterAbsorb ? "bbbb2222\tfeat: x\n" : `cccc3333\t${EDITS_COMMIT_MESSAGE}\nbbbb2222\tfeat: x\n`)
    }
    if (cmd.startsWith("jj git push")) return options.push ?? ok()
    return ok()
  }
  const deps: ApplyDeps = {
    findClone: async () => CLONE,
    exists: () => options.exists ?? true,
    exec: async (argv, cwd) => {
      calls.push(`${cwd === WS ? "ws" : cwd === CLONE ? "clone" : cwd}: ${argv.slice(1).join(" ")}`)
      return answers(argv)
    },
    readFile: async (path) => files[path] ?? null,
    writeFile: async (path, text) => {
      written[path] = text
    },
    checkouts: async () => ["/src/agents/shop-pr-7"],
    progress: () => {},
    confirm: async (plan) => {
      plans.push(plan)
      return options.yes ?? true
    },
  }
  return { deps, calls, written, plans }
}

/** The jj calls in the edit workspace, without the reads that only look. */
const changes = (calls: string[]) => calls.filter((c) => c.startsWith("ws: ") && !c.startsWith("ws: log") && !c.startsWith("ws: op log")).map((c) => c.slice(4))

describe("applying edits", () => {
  test("on your own PR: fetch, start at origin, write, describe, absorb into the stack, move the bookmark, confirm, push, a fresh @", async () => {
    const f = fake()
    const outcome = await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(outcome.kind).toBe("pushed")
    expect(f.calls.filter((c) => c.startsWith("clone"))).toEqual(["clone: workspace root --name default --ignore-working-copy", "clone: git fetch"])
    expect(changes(f.calls)).toEqual([
      "workspace update-stale",
      `new ${REMOTE}`,
      `describe -m ${EDITS_COMMIT_MESSAGE}`,
      `absorb --from @ --into trunk()..${LOCAL}`,
      "bookmark set feat/x -r @",
      "git push -b exact:feat/x",
      "new",
    ])
    expect(f.written).toEqual({ [`${WS}/src/a.ts`]: "one\nTWO\nthree\n" })
    expect(f.plans[0]).toMatchObject({
      own: true,
      commits: [
        { changeId: "cccc3333", description: EDITS_COMMIT_MESSAGE },
        { changeId: "bbbb2222", description: "feat: x" },
      ],
      remainder: { changeId: "cccc3333" },
      staleCheckouts: ["/src/agents/shop-pr-7"],
    })
  })

  test("on your own PR, an @ absorb emptied is abandoned and the bookmark is the rewritten tip", async () => {
    const f = fake({ emptyAfterAbsorb: true })
    await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(changes(f.calls).slice(4)).toEqual(["abandon @", "bookmark set feat/x -r @-", "git push -b exact:feat/x"])
    expect(f.plans[0]!.remainder).toBeNull()
  })

  test("on someone else's PR: one commit on top, no absorb, no stale checkouts", async () => {
    const f = fake()
    const outcome = await applyEdits(target(false), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(outcome.kind).toBe("pushed")
    expect(changes(f.calls)).toEqual([
      "workspace update-stale",
      `new ${REMOTE}`,
      `describe -m ${EDITS_COMMIT_MESSAGE}`,
      "bookmark set feat/x -r @",
      "git push -b exact:feat/x",
      "new",
    ])
    expect(f.plans[0]).toMatchObject({ own: false, remainder: null, staleCheckouts: [] })
  })

  test("a new workspace is added at the head; no local bookmark is tracked from origin first", async () => {
    const f = fake({ exists: false, local: "" })
    await applyEdits(target(false), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(f.calls).toContain(`clone: workspace add --name shop-riff-edits -r ${REMOTE} ${WS}`)
    expect(changes(f.calls).slice(0, 2)).toEqual(["bookmark track feat/x@origin", `new ${REMOTE}`])
  })

  test("a local bookmark not at origin stops before anything is written", async () => {
    const f = fake({ local: "dddd4444\n" })
    const outcome = await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(outcome).toEqual({ kind: "failed", reason: "feat/x is not where feat/x@origin is: someone has unpushed work on it", unplaced: [] })
    expect(changes(f.calls)).toEqual(["workspace update-stale"])
    expect(f.written).toEqual({})
  })

  test("edits that are not found go on without the batch stopping; none found pushes nothing", async () => {
    const f = fake()
    const outcome = await applyEdits(target(false), [edit("a", 2, ["two"], ["TWO"]), edit("gone", 1, ["nope"], ["x"], "src/b.ts")], f.deps)
    expect(outcome.kind).toBe("pushed")
    expect(f.plans[0]!.placed.map((p) => p.edit.id)).toEqual(["a"])
    expect(f.plans[0]!.unplaced.map((u) => u.edit.id)).toEqual(["gone"])

    const none = fake()
    const nothing = await applyEdits(target(false), [edit("gone", 1, ["nope"], ["x"])], none.deps)
    expect(nothing.kind).toBe("nothing-applies")
    expect(changes(none.calls)).toEqual(["workspace update-stale", `new ${REMOTE}`])
  })

  test("a refused push fails with what jj said and leaves the workspace as it is", async () => {
    const f = fake({ push: fail("Error: Failed to push some bookmarks\nHint: origin moved") })
    const outcome = await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(outcome).toMatchObject({ kind: "failed", reason: "jj git push failed: Failed to push some bookmarks; origin moved" })
    expect(changes(f.calls).at(-1)).toBe("git push -b exact:feat/x")
  })

  test("a declined push restores the workspace to the operation before the batch", async () => {
    const f = fake({ yes: false })
    const outcome = await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)
    expect(outcome.kind).toBe("declined")
    expect(changes(f.calls).at(-1)).toBe("op restore op-before")
    expect(f.calls.some((c) => c.includes("git push"))).toBe(false)
  })

  test("a failed fetch stops in the clone", async () => {
    const f = fake()
    f.deps.exec = async (argv, cwd) => {
      f.calls.push(argv.join(" "))
      if (argv.join(" ") === "jj git fetch") return fail("network down")
      return cwd === CLONE ? ok(`${CLONE}\n`) : ok()
    }
    expect(await applyEdits(target(true), [edit("a", 2, ["two"], ["TWO"])], f.deps)).toEqual({
      kind: "failed",
      reason: "jj git fetch failed: network down",
      unplaced: [],
    })
  })
})
