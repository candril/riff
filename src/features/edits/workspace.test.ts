import { describe, expect, test } from "bun:test"
import type { ExecOutcome } from "../agent-threads/start-session"
import { createWorkspaceLock, editWorkspaceDir, originHead, prepareEditWorkspace, releaseEditWorkspace, type EditWorkspaceDeps } from "./workspace"

const pr = { owner: "o", repo: "r", headRef: "feat/x" }
const HEAD = "a".repeat(40)
const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })

/** A jj that answers `jj log` with the remote head, moving it to `fetched` once `jj git fetch` ran. */
function fakeJj(opts: { remote: string | null; fetched?: string | null; exists?: boolean; fail?: string }) {
  const calls: { argv: string[]; cwd: string }[] = []
  let remote = opts.remote
  const deps: EditWorkspaceDeps = {
    findClone: async () => "/src/r-agent",
    exists: () => opts.exists ?? true,
    exec: async (argv, cwd) => {
      calls.push({ argv, cwd })
      const command = argv.slice(1, 3).join(" ")
      if (opts.fail && argv.join(" ").startsWith(opts.fail)) return { code: 1, stdout: "", stderr: "Error: boom" }
      if (command === "workspace root") return ok("/src/r\n")
      if (argv[1] === "log") return remote === null ? { code: 1, stdout: "", stderr: "no such revision" } : ok(remote)
      if (command === "git fetch") remote = opts.fetched === undefined ? remote : opts.fetched
      return ok()
    },
  }
  return { deps, calls, argvs: () => calls.map((c) => `${c.cwd}: ${c.argv.join(" ")}`) }
}

describe("prepareEditWorkspace", () => {
  const dir = editWorkspaceDir("/src/r", "r")

  test("beside the default workspace, under agents/", () => {
    expect(dir).toBe("/src/agents/r-riff-edits")
  })

  test("at the loaded head: no fetch, a new change on the remote head in the existing workspace", async () => {
    const jj = fakeJj({ remote: HEAD })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs()).toEqual([
      "/src/r-agent: jj workspace root --name default",
      `/src/r: jj log --no-graph -r ${originHead(pr)} -T commit_id`,
      `${dir}: jj workspace update-stale`,
      `${dir}: jj new ${originHead(pr)}`,
    ])
    expect(originHead(pr)).toBe('remote_bookmarks(exact:"feat/x", exact:"origin")')
  })

  test("origin behind what riff shows: fetch first; a missing workspace is added at the head", async () => {
    const jj = fakeJj({ remote: "old", fetched: HEAD, exists: false })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs()).toEqual([
      "/src/r-agent: jj workspace root --name default",
      `/src/r: jj log --no-graph -r ${originHead(pr)} -T commit_id`,
      "/src/r: jj git fetch",
      `/src/r: jj log --no-graph -r ${originHead(pr)} -T commit_id`,
      `/src/r: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`,
    ])
  })

  test("the branch moved past the loaded head on origin: nothing opens", async () => {
    const jj = fakeJj({ remote: "old", fetched: "newer" })
    const outcome = await prepareEditWorkspace(pr, HEAD, jj.deps)
    expect(outcome).toEqual({ kind: "failed", reason: "feat/x moved on origin since riff loaded it; refresh (gr) first" })
    expect(jj.argvs().some((a) => a.includes("jj new"))).toBe(false)
  })

  test("a fetch that fails says so", async () => {
    const jj = fakeJj({ remote: "old", fail: "jj git fetch" })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "jj git fetch failed: Error: boom" })
  })

  test("the branch is not on origin", async () => {
    const jj = fakeJj({ remote: null })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "feat/x is not on origin" })
  })

  test("no clone", async () => {
    const jj = fakeJj({ remote: HEAD })
    expect(await prepareEditWorkspace(pr, HEAD, { ...jj.deps, findClone: async () => null })).toEqual({ kind: "no-clone" })
    expect(jj.calls).toEqual([])
  })

  test("release abandons @ in the workspace", async () => {
    const jj = fakeJj({ remote: HEAD })
    expect(await releaseEditWorkspace(dir, jj.deps)).toBeNull()
    expect(jj.argvs()).toEqual([`${dir}: jj abandon @`])
    const failing = fakeJj({ remote: HEAD, fail: "jj abandon" })
    expect(await releaseEditWorkspace(dir, failing.deps)).toBe("jj abandon failed: Error: boom")
  })
})

describe("createWorkspaceLock", () => {
  test("one user at a time; the second waits, and says so", async () => {
    const lock = createWorkspaceLock()
    const order: string[] = []
    let releaseFirst!: () => void
    const first = lock.run(async () => {
      order.push("first in")
      await new Promise<void>((resolve) => (releaseFirst = resolve))
      order.push("first out")
    })
    let waited = false
    const second = lock.run(
      async () => {
        order.push("second in")
      },
      () => (waited = true)
    )
    await Promise.resolve()
    expect(waited).toBe(true)
    expect(lock.busy()).toBe(true)
    expect(order).toEqual(["first in"])
    releaseFirst()
    await Promise.all([first, second])
    expect(order).toEqual(["first in", "first out", "second in"])
    expect(lock.busy()).toBe(false)
  })

  test("a user that throws frees it", async () => {
    const lock = createWorkspaceLock()
    await expect(lock.run(async () => { throw new Error("x") })).rejects.toThrow("x")
    let waited = false
    expect(await lock.run(async () => 1, () => (waited = true))).toBe(1)
    expect(waited).toBe(false)
  })
})
