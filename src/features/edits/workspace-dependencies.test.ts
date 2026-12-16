import { describe, expect, test } from "bun:test"
import type { ExecOutcome } from "../agent-threads/start-session"
import { createWorkspaceDependencies, type DependencyDeps } from "./workspace-dependencies"

const WS = "/src/agents/r-riff-edits"
const CLONE = "/src/r"
const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })
const bytes = (text: string) => new TextEncoder().encode(text)

function fakeFs(opts: { tracked: string[]; files?: Record<string, string>; dirs?: string[]; restore?: (argv: string[]) => ExecOutcome }) {
  const files = new Map(Object.entries(opts.files ?? {}))
  const dirs = new Set(opts.dirs ?? [])
  const calls: string[] = []
  const links: [string, string][] = []
  const toasts: [string, string][] = []
  let finishRestore: () => void = () => {}
  const restoreGate = new Promise<void>((resolve) => (finishRestore = resolve))
  const deps: DependencyDeps = {
    exec: async (argv, cwd) => {
      calls.push(`${cwd}: ${argv.join(" ")}`)
      if (argv[0] === "jj") return ok(opts.tracked.join("\n") + "\n")
      if (argv[0] === "git") return ok("/src/r/.git\n")
      if (argv[0] === "dotnet") {
        await restoreGate
        return opts.restore?.(argv) ?? ok()
      }
      return { code: 1, stdout: "", stderr: "unexpected" }
    },
    exists: (path) => dirs.has(path) || files.has(path) || links.some(([, at]) => at === path),
    read: async (path) => (files.has(path) ? bytes(files.get(path)!) : null),
    write: async (path, text) => {
      files.set(path, text)
    },
    symlink: async (target, path) => {
      links.push([target, path])
    },
    notify: (message, variant) => {
      toasts.push([message, variant])
    },
  }
  return { deps, calls, links, toasts, files, finishRestore }
}

describe("node_modules", () => {
  const tracked = ["package.json", "bun.lock", "web/package.json", "src/a.ts"]

  test("linked from the clone where the lockfile is the clone's, and excluded so jj does not track the link", async () => {
    const fs = fakeFs({
      tracked,
      files: { [`${WS}/bun.lock`]: "lock v1", [`${CLONE}/bun.lock`]: "lock v1", "/src/r/.git/info/exclude": "# git ls-files --others\n" },
      dirs: [`${CLONE}/node_modules`, `${CLONE}/web/node_modules`],
    })
    const outcome = await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)
    expect(outcome).toEqual({ linked: ["", "web"], notes: [], restore: null })
    expect(fs.links).toEqual([
      [`${CLONE}/node_modules`, `${WS}/node_modules`],
      [`${CLONE}/web/node_modules`, `${WS}/web/node_modules`],
    ])
    expect(fs.files.get("/src/r/.git/info/exclude")).toBe(
      "# git ls-files --others\n# riff: its edit workspace links node_modules from the clone\n/node_modules\n/web/node_modules\n"
    )
    expect(fs.toasts).toEqual([])
  })

  test("a lockfile that differs from the clone's: not linked, said once", async () => {
    const fs = fakeFs({
      tracked,
      files: { [`${WS}/bun.lock`]: "lock v2", [`${CLONE}/bun.lock`]: "lock v1" },
      dirs: [`${CLONE}/node_modules`],
    })
    const deps = createWorkspaceDependencies()
    const outcome = await deps.ready(WS, CLONE, fs.deps)
    expect(outcome.linked).toEqual([])
    expect(outcome.notes).toEqual(["node_modules not linked in .: its lockfile differs from the clone's"])
    expect(fs.links).toEqual([])
    expect(fs.files.has("/src/r/.git/info/exclude")).toBe(false)
    await deps.ready(WS, CLONE, fs.deps)
    expect(fs.toasts).toEqual([["node_modules not linked in .: its lockfile differs from the clone's", "info"]])
  })

  test("no lockfile to compare: not linked", async () => {
    const fs = fakeFs({ tracked: ["package.json"], dirs: [`${CLONE}/node_modules`] })
    const outcome = await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)
    expect(outcome.linked).toEqual([])
    expect(outcome.notes).toEqual(["node_modules not linked in .: no lockfile to compare with the clone's"])
  })

  test("already there, or none in the clone: nothing to do", async () => {
    const fs = fakeFs({
      tracked,
      files: { [`${WS}/bun.lock`]: "x", [`${CLONE}/bun.lock`]: "x" },
      dirs: [`${CLONE}/node_modules`, `${WS}/node_modules`],
    })
    expect(await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)).toEqual({ linked: [], notes: [], restore: null })
    expect(fs.calls.some((c) => c.includes("git rev-parse"))).toBe(false)
  })
})

describe("dotnet restore", () => {
  const tracked = ["Dg.slnx", "src/App/App.csproj", "src/App/Program.cs"]

  test("started in the background once per workspace, on the solution, toasting while it runs and when done", async () => {
    const fs = fakeFs({ tracked })
    const deps = createWorkspaceDependencies()
    const first = await deps.ready(WS, CLONE, fs.deps)
    expect(first.restore).not.toBeNull()
    expect(fs.toasts).toEqual([["Restoring .NET packages in r-riff-edits…", "info"]])

    // Still running: a second ge does not start another.
    const second = await deps.ready(WS, CLONE, fs.deps)
    expect(second.restore).toBeNull()

    fs.finishRestore()
    await first.restore
    expect(fs.calls.filter((c) => c.includes("dotnet"))).toEqual([`${WS}: dotnet restore Dg.slnx`])
    expect(fs.toasts.at(-1)).toEqual([".NET packages restored in r-riff-edits", "success"])

    expect((await deps.ready(WS, CLONE, fs.deps)).restore).toBeNull()
  })

  test("a workspace already restored (obj/ there) is left alone", async () => {
    const fs = fakeFs({ tracked, dirs: [`${WS}/src/App/obj`] })
    expect((await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)).restore).toBeNull()
    expect(fs.toasts).toEqual([])
  })

  test("no solution: each project; a failure is said", async () => {
    const fs = fakeFs({
      tracked: ["a/A.csproj", "b/B.csproj"],
      restore: (argv) => (argv[2] === "b/B.csproj" ? { code: 1, stdout: "", stderr: "error NU1101: Unable to find package" } : ok()),
    })
    const outcome = await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)
    fs.finishRestore()
    await outcome.restore
    expect(fs.calls.filter((c) => c.includes("dotnet"))).toEqual([`${WS}: dotnet restore a/A.csproj`, `${WS}: dotnet restore b/B.csproj`])
    expect(fs.toasts.at(-1)?.[1]).toBe("error")
    expect(fs.toasts.at(-1)?.[0]).toContain("dotnet restore b/B.csproj failed")
  })

  test("no .NET project: nothing started", async () => {
    const fs = fakeFs({ tracked: ["README.md"] })
    expect((await createWorkspaceDependencies().ready(WS, CLONE, fs.deps)).restore).toBeNull()
  })
})
