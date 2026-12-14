import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { parsePrLink } from "../features/deep-link/parse"
import type { SendOutcome } from "../features/deep-link/socket"
import { OPEN_USAGE, parseFileLine, runOpenCli } from "./open"

const PR = "https://github.com/acme/widgets/pull/42"

function run(
  args: string[],
  opts: { outcome?: SendOutcome; tmux?: boolean; tmuxError?: string; window?: string | null } = {}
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
