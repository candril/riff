import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { parsePrLink } from "../features/deep-link/parse"
import type { SendOutcome } from "../features/deep-link/socket"
import { githubRepo, OPEN_USAGE, parseFileLine, pushedPrUrl, runOpenCli, type ExecResult } from "./open"

const PR = "https://github.com/acme/widgets/pull/42"

function run(
  args: string[],
  opts: {
    outcome?: SendOutcome
    tmux?: boolean
    tmuxError?: string
    window?: string | null
    exec?: (argv: string[], cwd: string) => Promise<ExecResult>
  } = {}
) {
  const sent: Array<{ path: string; url: string }> = []
  const tmuxCalls: string[][] = []
  const out: string[] = []
  const errors: string[] = []
  const code = runOpenCli(args, {
    send: async (path, url) => {
      sent.push({ path, url })
      return opts.outcome ?? { kind: "no-instance" }
    },
    socketFor: (source) => `/sock/${source}`,
    insideTmux: () => opts.tmux ?? false,
    tmux: async (tmuxArgs) => {
      tmuxCalls.push(tmuxArgs)
      return opts.tmuxError ?? null
    },
    callerWindow: async () => (opts.window === undefined ? "@7" : opts.window),
    cwd: () => "/work/widgets",
    exec: opts.exec ?? (async () => ({ code: 1, stdout: "" })),
    out: (line) => void out.push(line),
    error: (line) => void errors.push(line),
  })
  return code.then((exit) => ({ exit, sent, tmuxCalls, out, errors }))
}

test("file:line becomes GitHub's diff anchor: sha256 of the path, R and the line", async () => {
  const { sent } = await run([PR, "src/a.ts:12"], { outcome: { kind: "ok" } })

  const hash = createHash("sha256").update("src/a.ts").digest("hex")
  expect(sent[0]!.url).toBe(`${PR}/files#diff-${hash}R12`)
  expect(parsePrLink(sent[0]!.url)?.fragment).toEqual({
    kind: "target",
    target: { kind: "file", pathHash: hash, line: { side: "RIGHT", number: 12 } },
  })
})

test("a bare file names the file's heading; ./ is dropped", async () => {
  const { sent } = await run([PR, "./src/a.ts"], { outcome: { kind: "ok" } })

  const hash = createHash("sha256").update("src/a.ts").digest("hex")
  expect(sent[0]!.url).toBe(`${PR}/files#diff-${hash}`)
})

test("parseFileLine reads the last colon as the line and rejects a bad one", () => {
  expect(parseFileLine("a:b.ts:3")).toEqual({ path: "a:b.ts", line: 3 })
  expect(parseFileLine("a.ts:0")).toBeNull()
  expect(parseFileLine("a.ts:x")).toBeNull()
  expect(parseFileLine(":3")).toBeNull()
})

test("a running riff with the PR gets the link, and no tmux window opens", async () => {
  const result = await run([PR], { outcome: { kind: "ok" }, tmux: true })

  expect(result.exit).toBe(0)
  expect(result.sent).toEqual([{ path: "/sock/gh:acme/widgets#42", url: PR }])
  expect(result.tmuxCalls).toEqual([])
})

test("a riff that refuses the link is reported, not replaced by a new one", async () => {
  const result = await run([PR], { outcome: { kind: "refused", message: "no such file" }, tmux: true })

  expect(result.exit).toBe(2)
  expect(result.errors).toEqual(["riff open: no such file"])
  expect(result.tmuxCalls).toEqual([])
})

test("with no riff on the PR, a new tmux window left of the caller's runs riff on the link", async () => {
  const hash = createHash("sha256").update("src/a.ts").digest("hex")
  const result = await run([PR, "src/a.ts:7"], { tmux: true })

  expect(result.exit).toBe(0)
  expect(result.tmuxCalls).toEqual([
    ["new-window", "-b", "-t", "@7", "-c", "/work/widgets", "riff", `${PR}/files#diff-${hash}R7`],
  ])
})

test("riff open alone starts plain riff, the local changes against trunk, left of the caller's window", async () => {
  const result = await run([], { tmux: true, outcome: { kind: "ok" } })

  expect(result.exit).toBe(0)
  expect(result.sent).toEqual([])
  expect(result.tmuxCalls).toEqual([["new-window", "-b", "-t", "@7", "-c", "/work/widgets", "riff"]])
})

test("with the caller's window unknown, -b falls back to the session's active window", async () => {
  const result = await run([], { tmux: true, window: null })

  expect(result.tmuxCalls).toEqual([["new-window", "-b", "-c", "/work/widgets", "riff"]])
})

test("riff open alone outside tmux prints plain riff", async () => {
  const result = await run([])

  expect(result.exit).toBe(0)
  expect(result.tmuxCalls).toEqual([])
  expect(result.out).toEqual(["riff"])
})

test("a tmux failure is reported", async () => {
  const result = await run([PR], { tmux: true, tmuxError: "no server running" })

  expect(result.exit).toBe(1)
  expect(result.errors).toEqual(["riff open: no server running"])
})

test("outside tmux the command is printed, quoted for a shell", async () => {
  const hash = createHash("sha256").update("src/a.ts").digest("hex")
  const result = await run([PR, "src/a.ts:7"])

  expect(result.exit).toBe(0)
  expect(result.tmuxCalls).toEqual([])
  expect(result.out).toEqual([`riff '${PR}/files#diff-${hash}R7'`])
})

test("anything but a PR link and an optional file:line is a usage error", async () => {
  expect((await run([""])).errors).toEqual([OPEN_USAGE])
  expect((await run([PR, "a", "b"])).exit).toBe(1)
  expect((await run(["https://example.com/x"])).exit).toBe(1)
  expect((await run([PR, "a.ts:nope"])).exit).toBe(1)
})

test("a PR link cut off before its number starts nothing", async () => {
  const cut = "https://github.com/acme/widgets/pull/"
  const result = await run([cut], { tmux: true })

  expect(result.exit).toBe(1)
  expect(result.errors).toEqual([`riff open: not a GitHub pull request link: ${cut}`])
  expect(result.sent).toEqual([])
  expect(result.tmuxCalls).toEqual([])
})

const ORIGIN = "origin\tgit@github.com:acme/widgets.git\n"

interface FakeRepo {
  jj?: { heads: string[]; above?: string; remotes?: string }
  git?: { branch?: string; upstream?: string; status?: string; ahead?: string; remoteUrl?: string }
  prs?: Array<{ url: string }>
}

/** An exec that answers jj, git and gh as the repo describes, recording every call. */
function fakeExec(repo: FakeRepo) {
  const calls: string[][] = []
  const ok = (stdout: string): ExecResult => ({ code: 0, stdout })
  const fail: ExecResult = { code: 1, stdout: "" }
  const exec = async (argv: string[]): Promise<ExecResult> => {
    calls.push(argv)
    const [tool, sub] = argv
    if (tool === "jj") {
      if (!repo.jj) return fail
      if (sub === "root") return ok("/work/widgets\n")
      if (sub === "git") return ok(repo.jj.remotes ?? ORIGIN)
      const revset = argv[argv.indexOf("-r") + 1]!
      if (revset.startsWith("heads(")) return ok(repo.jj.heads.map((line) => `${line}\n`).join(""))
      return ok(repo.jj.above ?? "")
    }
    if (tool === "git") {
      const git = repo.git
      if (!git) return fail
      if (sub === "rev-parse") return ok("true\n")
      if (sub === "symbolic-ref") return git.branch ? ok(`${git.branch}\n`) : fail
      if (sub === "for-each-ref") return ok(git.upstream ? `${git.upstream}\n` : "\n")
      if (sub === "status") return ok(git.status ?? "")
      if (sub === "rev-list") return ok(`${git.ahead ?? "0"}\n`)
      if (sub === "remote") return ok(`${git.remoteUrl ?? "https://github.com/acme/widgets.git"}\n`)
    }
    if (tool === "gh") return ok(JSON.stringify(repo.prs ?? []))
    return fail
  }
  return { exec, calls }
}

const PUSHED = "c0ffee\tfeat\tfeat@git,feat@origin"

test("jj: a pushed bookmark with nothing above it and an open PR opens the PR", async () => {
  const fake = fakeExec({ jj: { heads: [PUSHED] }, prs: [{ url: PR }] })
  const result = await run([], { tmux: true, exec: fake.exec })

  expect(result.exit).toBe(0)
  expect(result.sent).toEqual([{ path: "/sock/gh:acme/widgets#42", url: PR }])
  expect(result.tmuxCalls).toEqual([["new-window", "-b", "-t", "@7", "-c", "/work/widgets", "riff", PR]])
  expect(fake.calls.find(([tool]) => tool === "gh")).toEqual([
    "gh", "pr", "list", "--head", "feat", "--state", "open", "--json", "url", "--limit", "1", "--repo", "acme/widgets",
  ])
  expect(fake.calls.find((argv) => argv.includes("c0ffee..@ ~ empty()"))).toBeDefined()
})

test("jj: a PR found while a riff has it open is handed over, no window", async () => {
  const fake = fakeExec({ jj: { heads: [PUSHED] }, prs: [{ url: PR }] })
  const result = await run([], { tmux: true, outcome: { kind: "ok" }, exec: fake.exec })

  expect(result.sent.map((s) => s.url)).toEqual([PR])
  expect(result.tmuxCalls).toEqual([])
})

const LOCAL = [["new-window", "-b", "-t", "@7", "-c", "/work/widgets", "riff"]]

test("jj: a non-empty change above the pushed bookmark opens the local changes", async () => {
  const fake = fakeExec({ jj: { heads: [PUSHED], above: "beef\n" }, prs: [{ url: PR }] })
  const result = await run([], { tmux: true, exec: fake.exec })

  expect(result.tmuxCalls).toEqual(LOCAL)
  expect(result.sent).toEqual([])
  expect(fake.calls.some(([tool]) => tool === "gh")).toBe(false)
})

test("jj: no bookmark between trunk and @ opens the local changes", async () => {
  const fake = fakeExec({ jj: { heads: [] }, prs: [{ url: PR }] })
  expect((await run([], { tmux: true, exec: fake.exec })).tmuxCalls).toEqual(LOCAL)
})

test("jj: a bookmark ahead of origin (or never pushed) opens the local changes", async () => {
  for (const line of ["c0ffee\tfeat\tfeat@git", "c0ffee\tfeat\t", "c0ffee\tfeat\tother@origin"]) {
    const fake = fakeExec({ jj: { heads: [line] }, prs: [{ url: PR }] })
    expect((await run([], { tmux: true, exec: fake.exec })).tmuxCalls).toEqual(LOCAL)
  }
})

test("jj: two bookmarked heads are no single PR, so local", async () => {
  const fake = fakeExec({ jj: { heads: [PUSHED, "d00d\tfix\tfix@origin"] }, prs: [{ url: PR }] })
  expect((await run([], { tmux: true, exec: fake.exec })).tmuxCalls).toEqual(LOCAL)
})

test("jj: a pushed bookmark without an open PR opens the local changes", async () => {
  const fake = fakeExec({ jj: { heads: [PUSHED] }, prs: [] })
  expect((await run([], { tmux: true, exec: fake.exec })).tmuxCalls).toEqual(LOCAL)
})

test("jj: of several bookmarks on the commit, the one on origin names the PR", async () => {
  const fake = fakeExec({ jj: { heads: ["c0ffee\twip,feat\tfeat@origin"] }, prs: [{ url: PR }] })
  expect(await pushedPrUrl("/work/widgets", fake.exec)).toBe(PR)
  expect(fake.calls.find(([tool]) => tool === "gh")?.[4]).toBe("feat")
})

test("git: a clean branch even with its upstream and an open PR opens the PR", async () => {
  const fake = fakeExec({ git: { branch: "feat", upstream: "origin\tfeat" }, prs: [{ url: PR }] })
  expect(await pushedPrUrl("/work/widgets", fake.exec)).toBe(PR)
  expect(fake.calls.find(([tool]) => tool === "gh")).toContain("acme/widgets")
})

test("git: the upstream's branch name is the PR head, not the local one", async () => {
  const fake = fakeExec({ git: { branch: "local-feat", upstream: "origin\tteam/feat" }, prs: [{ url: PR }] })
  await pushedPrUrl("/work/widgets", fake.exec)
  expect(fake.calls.find(([tool]) => tool === "gh")?.[4]).toBe("team/feat")
})

test("git: uncommitted, unpushed, no upstream, detached or no PR means local", async () => {
  const cases: FakeRepo[] = [
    { git: { branch: "feat", upstream: "origin\tfeat", status: " M a.ts\n" }, prs: [{ url: PR }] },
    { git: { branch: "feat", upstream: "origin\tfeat", ahead: "2" }, prs: [{ url: PR }] },
    { git: { branch: "feat" }, prs: [{ url: PR }] },
    { git: {}, prs: [{ url: PR }] },
    { git: { branch: "feat", upstream: "origin\tfeat" }, prs: [] },
  ]
  for (const repo of cases) {
    expect(await pushedPrUrl("/work/widgets", fakeExec(repo).exec)).toBeNull()
  }
})

test("outside a repo there is no PR to find", async () => {
  expect(await pushedPrUrl("/tmp", fakeExec({}).exec)).toBeNull()
})

test("githubRepo reads ssh and https remotes", () => {
  expect(githubRepo("git@github.com:acme/widgets.git")).toBe("acme/widgets")
  expect(githubRepo("https://github.com/acme/widgets")).toBe("acme/widgets")
  expect(githubRepo("https://gitlab.com/acme/widgets.git")).toBeNull()
})
