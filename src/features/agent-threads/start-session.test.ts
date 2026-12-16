import { expect, test } from "bun:test"
import type { CardoSession } from "../../providers/opencode/cardo"
import { prWorkspaceDir, startPrSession, type ExecOutcome, type PrHead, type SessionStarterDeps } from "./start-session"

const PR: PrHead = {
  owner: "owner",
  repo: "repo",
  number: 7,
  url: "https://github.com/owner/repo/pull/7",
  title: "Greets",
  headRef: "feat/greet",
  fork: null,
}

const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })

function starter(options: { clone?: string | null; existing?: string[]; exec?: (argv: string[]) => ExecOutcome; create?: () => Promise<CardoSession> } = {}) {
  const calls: Array<{ argv: string[]; cwd: string } | { session: string; title: string }> = []
  const steps: string[] = []
  const deps: SessionStarterDeps = {
    findClone: async () => (options.clone === undefined ? "/src/repo" : options.clone),
    exec: async (argv, cwd) => {
      calls.push({ argv, cwd })
      if (options.exec) return options.exec(argv)
      return argv.join(" ") === "jj workspace root --name default" ? ok("/src/repo\n") : ok()
    },
    exists: (path) => (options.existing ?? []).includes(path),
    createSession: async (directory, title) => {
      calls.push({ session: directory, title })
      return options.create ? options.create() : { sessionID: "ses_new", directory, service: "http://127.0.0.1:4096" }
    },
    progress: (step) => void steps.push(step),
  }
  return { deps, calls, steps }
}

test("the workspace sits beside the clone under agents/, named for the PR", () => {
  expect(prWorkspaceDir("/src/repo", "repo", 7)).toBe("/src/agents/repo-pr-7")
})

test("fetches, adds a workspace at the PR's head bookmark on origin, then starts the session in it", async () => {
  const { deps, calls, steps } = starter()
  const outcome = await startPrSession(PR, deps)
  expect(outcome).toEqual({
    kind: "started",
    session: { sessionID: "ses_new", directory: "/src/agents/repo-pr-7", service: "http://127.0.0.1:4096" },
    directory: "/src/agents/repo-pr-7",
    reused: false,
  })
  expect(calls).toEqual([
    { argv: ["jj", "workspace", "root", "--name", "default", "--ignore-working-copy"], cwd: "/src/repo" },
    { argv: ["jj", "git", "fetch"], cwd: "/src/repo" },
    { argv: ["jj", "workspace", "list", "--ignore-working-copy", "-T", 'name ++ "\\t" ++ root ++ "\\n"'], cwd: "/src/repo" },
    {
      argv: ["jj", "workspace", "add", "--name", "repo-pr-7", "-r", 'remote_bookmarks(exact:"feat/greet", exact:"origin")', "/src/agents/repo-pr-7"],
      cwd: "/src/repo",
    },
    { session: "/src/agents/repo-pr-7", title: "#7 Greets" },
  ])
  expect(steps).toEqual(["finding the clone", "fetching in /src/repo", "adding workspace /src/agents/repo-pr-7", "starting the session"])
})

test("a clone found inside one of the agents' workspaces puts the PR's beside the default workspace", async () => {
  const { deps, calls } = starter({
    clone: "/src/agents/other",
    exec: (argv) => (argv[1] === "workspace" && argv[2] === "root" ? ok("/src/repo\n") : ok()),
  })
  const outcome = await startPrSession(PR, deps)
  expect(outcome.kind === "started" && outcome.directory).toBe("/src/agents/repo-pr-7")
  expect(calls[0]).toEqual({ argv: ["jj", "workspace", "root", "--name", "default", "--ignore-working-copy"], cwd: "/src/agents/other" })
})

test("an existing workspace for the PR is reused: fetched, never added again", async () => {
  const { deps, calls } = starter({ existing: ["/src/agents/repo-pr-7"] })
  const outcome = await startPrSession(PR, deps)
  expect(outcome.kind === "started" && outcome.reused).toBe(true)
  expect(calls.map((c) => ("argv" in c ? c.argv.slice(0, 3).join(" ") : "session"))).toEqual(["jj workspace root", "jj git fetch", "session"])
})

test("no clone: nothing runs", async () => {
  const { deps, calls } = starter({ clone: null })
  expect(await startPrSession(PR, deps)).toEqual({ kind: "no-clone" })
  expect(calls).toEqual([])
})

test("a fork's PR is refused: its branch is not on origin", async () => {
  const { deps, calls } = starter()
  const outcome = await startPrSession({ ...PR, fork: "someone/repo" }, deps)
  expect(outcome).toEqual({ kind: "failed", reason: "#7's branch is on the fork someone/repo, not on origin" })
  expect(calls).toEqual([])
})

test("a failed jj command names itself and its error line, and nothing after it runs", async () => {
  const { deps, calls } = starter({
    exec: (argv) =>
      argv[1] === "git" ? { code: 1, stdout: "", stderr: "Fetching...\nError: could not resolve host\n" } : ok("/src/repo\n"),
  })
  expect(await startPrSession(PR, deps)).toEqual({ kind: "failed", reason: "jj git fetch failed: could not resolve host" })
  expect(calls).toHaveLength(2)
})

test("a server that refuses the session fails the start with its reason", async () => {
  const { deps } = starter({ create: () => Promise.reject(new Error("no opencode service running (no service.json)")) })
  expect(await startPrSession(PR, deps)).toEqual({
    kind: "failed",
    reason: "starting the session failed: no opencode service running (no service.json)",
  })
})
