import { describe, expect, test } from "bun:test"
import type { ExecOutcome } from "../agent-threads/start-session"
import { editWorkspaceDir, originHead, prepareEditWorkspace, releaseEditWorkspace, type EditWorkspaceDeps } from "./workspace"

const pr = { owner: "o", repo: "r", headRef: "feat/x" }
const HEAD = "a".repeat(40)
const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })

/** A jj that answers `jj log` with the remote head, moving it to `fetched` once `jj git fetch` ran. */
function fakeJj(opts: { remote: string | null; fetched?: string | null; exists?: boolean | ((path: string) => boolean); fail?: string; answer?: (argv: string[], cwd: string) => ExecOutcome | undefined }) {
  const calls: { argv: string[]; cwd: string }[] = []
  let remote = opts.remote
  const deps: EditWorkspaceDeps = {
    findClone: async () => "/src/r-agent",
    exists: (path) => (typeof opts.exists === "function" ? opts.exists(path) : (opts.exists ?? true)),
    exec: async (argv, cwd) => {
      calls.push({ argv, cwd })
      const answered = opts.answer?.(argv, cwd)
      if (answered) return answered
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
      "/src/r-agent: jj workspace root --name default --ignore-working-copy",
      `/src/r: jj log --ignore-working-copy --no-graph -r ${originHead(pr)} -T commit_id`,
      `${dir}: jj workspace update-stale`,
      `${dir}: jj new ${originHead(pr)}`,
    ])
    expect(originHead(pr)).toBe('remote_bookmarks(exact:"feat/x", exact:"origin")')
  })

  test("origin behind what riff shows: fetch first; a missing workspace is added at the head", async () => {
    const jj = fakeJj({ remote: "old", fetched: HEAD, exists: false })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs()).toEqual([
      "/src/r-agent: jj workspace root --name default --ignore-working-copy",
      `/src/r: jj log --ignore-working-copy --no-graph -r ${originHead(pr)} -T commit_id`,
      "/src/r: jj git fetch",
      `/src/r: jj log --ignore-working-copy --no-graph -r ${originHead(pr)} -T commit_id`,
      `/src/r: jj workspace list --ignore-working-copy -T name ++ "\\t" ++ root ++ "\\n"`,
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
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "jj git fetch failed: boom" })
  })

  test("the branch is not on origin", async () => {
    const jj = fakeJj({ remote: null })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "feat/x is not on origin" })
  })

  test("a ready workspace is readied for language servers with the clone it belongs to; a failed one is not", async () => {
    const readied: [string, string][] = []
    const ready = async (directory: string, clone: string) => {
      readied.push([directory, clone])
    }
    const jj = fakeJj({ remote: HEAD })
    expect(await prepareEditWorkspace(pr, HEAD, { ...jj.deps, ready })).toEqual({ kind: "ready", directory: dir })
    expect(readied).toEqual([[dir, "/src/r"]])

    const moved = fakeJj({ remote: "old", fetched: "newer" })
    await prepareEditWorkspace(pr, HEAD, { ...moved.deps, ready })
    expect(readied).toHaveLength(1)
  })

  test("no clone", async () => {
    const jj = fakeJj({ remote: HEAD })
    expect(await prepareEditWorkspace(pr, HEAD, { ...jj.deps, findClone: async () => null })).toEqual({ kind: "no-clone" })
    expect(jj.calls).toEqual([])
  })

  test("release abandons @ in the workspace", async () => {
    const jj = fakeJj({ remote: HEAD })
    expect(await releaseEditWorkspace(dir, jj.deps)).toBeNull()
    expect(jj.argvs()).toEqual([`${dir}: jj workspace update-stale`, `${dir}: jj abandon @`])
    const failing = fakeJj({ remote: HEAD, fail: "jj abandon" })
    expect(await releaseEditWorkspace(dir, failing.deps)).toBe("jj abandon failed: boom")
  })

  const failed = (stderr: string): ExecOutcome => ({ code: 1, stdout: "", stderr })

  test("a clone made by an older jj, with no recorded path for default: the checkout holding the store is the clone", async () => {
    const jj = fakeJj({
      remote: HEAD,
      answer: (argv) => (argv.includes("--name") && argv[2] === "root" ? failed("Error: Workspace has no recorded path: default\n") : undefined),
    })
    // The fake clone has no `.jj/repo` on disk, so it is taken for the store's own checkout.
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs()[1]).toBe("/src/r-agent: jj workspace root --ignore-working-copy")
  })

  test("a git clone without jj: one line saying what to run", async () => {
    const jj = fakeJj({ remote: HEAD, answer: (argv) => (argv[2] === "root" ? failed('Error: There is no jj repo in "."\n') : undefined) })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "/src/r-agent is not a jj repo: run `jj git init --colocate` there" })
  })

  test("a stale clone is fetched past its working copy, which it is never asked to update", async () => {
    const jj = fakeJj({
      remote: "old",
      fetched: HEAD,
      answer: (argv) => (argv.join(" ") === "jj git fetch" ? failed("Error: The working copy is stale (not updated since operation 1)\nHint: Run `jj workspace update-stale`") : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs()).toContain("/src/r: jj git fetch --ignore-working-copy")
    expect(jj.argvs().some((a) => a.startsWith("/src/r: jj workspace update-stale"))).toBe(false)
  })

  test("its directory deleted while jj and git still know it: both leftovers cleared, the workspace added again", async () => {
    let adds = 0
    const jj = fakeJj({
      remote: HEAD,
      exists: false,
      answer: (argv) => {
        if (argv[2] !== "add") return undefined
        adds++
        if (adds === 1) return failed("Error: Workspace named 'r-riff-edits' already exists")
        if (adds === 2) return failed(`Error: Git process failed: External git program failed:\nfatal: '${dir}' is a missing but already registered worktree;`)
        return undefined
      },
    })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs().filter((a) => !a.includes(" log ") && !a.includes("root"))).toEqual([
      `/src/r: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`,
      "/src/r: jj workspace forget --ignore-working-copy r-riff-edits",
      `/src/r: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`,
      "/src/r: git worktree prune",
      `/src/r: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`,
    ])
  })

  test("a directory there that holds no workspace is put aside and the workspace added", async () => {
    const jj = fakeJj({
      remote: HEAD,
      exists: (path) => path === dir,
      answer: (argv) => (argv[1] === "new" ? failed('Error: There is no jj repo in "."') : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "ready", directory: dir })
    const argvs = jj.argvs()
    expect(argvs.some((a) => a.startsWith(`/src/r: mv ${dir} ${dir}.broken-`))).toBe(true)
    expect(argvs.at(-1)).toBe(`/src/r: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`)
  })

  test("a workspace whose jj new fails for another reason says so, with jj's hint", async () => {
    const jj = fakeJj({
      remote: HEAD,
      answer: (argv) => (argv[1] === "new" ? failed("Error: Concurrent modification\nHint: try again\nSee https://docs") : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({ kind: "failed", reason: "jj new failed: Concurrent modification; try again" })
  })

  const STALE = "Error: The working copy is stale (not updated since operation 1).\nHint: Run `jj workspace update-stale` to update it.\nSee https://docs"
  const listing = (argv: string[]) => argv[2] === "list" ? ok("default\t/src/r\nold\t\nmine\t/src/agents/mine\nother\t/src/agents/other\n") : undefined

  test("a stale clone: the workspace is added from riff's own workspace, never updating the clone", async () => {
    const jj = fakeJj({
      remote: HEAD,
      exists: (path) => path !== dir,
      answer: (argv, cwd) => listing(argv) ?? (argv[2] === "add" && cwd === "/src/r" ? failed(STALE) : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, { ...jj.deps, cwd: "/src/agents/mine/sub" })).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs().filter((a) => a.includes("workspace add"))).toEqual([`/src/agents/mine: jj workspace add --name r-riff-edits -r ${originHead(pr)} ${dir}`])
    expect(jj.argvs().some((a) => a.includes("update-stale"))).toBe(false)
  })

  test("riff runs outside the repo: the clone first, then the other workspaces until one is not stale", async () => {
    const jj = fakeJj({
      remote: HEAD,
      exists: (path) => path !== dir,
      answer: (argv, cwd) => listing(argv) ?? (argv[2] === "add" && cwd !== "/src/agents/other" ? failed(STALE) : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, { ...jj.deps, cwd: "/elsewhere" })).toEqual({ kind: "ready", directory: dir })
    expect(jj.argvs().filter((a) => a.includes("workspace add")).map((a) => a.split(":")[0])).toEqual(["/src/r", "/src/agents/mine", "/src/agents/other"])
  })

  test("every workspace stale: one line saying what to run where", async () => {
    const jj = fakeJj({
      remote: HEAD,
      exists: (path) => path !== dir,
      answer: (argv) => listing(argv) ?? (argv[2] === "add" ? failed(STALE) : undefined),
    })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({
      kind: "failed",
      reason: "jj workspace add failed: /src/r and every other workspace of it are stale: run `jj workspace update-stale` in /src/r, then try again",
    })
  })

  test("a stale clone with no other workspace says the same of the clone alone", async () => {
    const jj = fakeJj({ remote: HEAD, exists: false, answer: (argv) => (argv[2] === "add" ? failed(STALE) : undefined) })
    expect(await prepareEditWorkspace(pr, HEAD, jj.deps)).toEqual({
      kind: "failed",
      reason: "jj workspace add failed: /src/r is stale: run `jj workspace update-stale` in /src/r, then try again",
    })
  })
})
