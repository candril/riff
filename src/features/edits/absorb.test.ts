import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { hashLines } from "../../utils/line-hash"
import { ABSORB_ARGS, absorbedInto, absorbGuard, absorbToast, jjIn, runAbsorbHandEdits, withoutHandEdits, type JjRunner } from "./absorb"
import { createEditsState } from "./state"
import type { Edit } from "./types"

const hand = (over: Partial<Edit> = {}): Edit => {
  const before = over.before ?? ["b"]
  return {
    id: "h1",
    kind: "hand",
    path: "f.txt",
    base: "change-at",
    startLine: 2,
    endLine: 1 + before.length,
    before,
    after: ["B"],
    beforeHash: hashLines(before),
    capture: "c1",
    created: "2026-12-15T10:00:00.000Z",
    state: { kind: "pending" },
    ...over,
  }
}

describe("absorb argv", () => {
  test("absorbs @ into the reviewed stack below it only", () => {
    expect([...ABSORB_ARGS]).toEqual(["absorb", "--from", "@", "--into", "trunk()..@-", "--color", "never"])
  })

  test("reads where absorb put the lines, and says so with jj undo", () => {
    const stderr = "Absorbed changes into 2 revisions:\n  pkmwvwvx 9d4ac2a9 two\n  mrxrxkkz f8f65940 one\nWorking copy  (@) now at: x\n"
    const into = absorbedInto(stderr)
    expect(into).toEqual(["pkmwvwvx 9d4ac2a9 two", "mrxrxkkz f8f65940 one"])
    expect(absorbToast(into)).toBe("Absorbed into 2 changes: two, one · jj undo reverts it")
    expect(absorbToast([])).toContain("moved nothing")
  })
})

describe("withoutHandEdits", () => {
  test("takes each edit's written lines back to what they replaced", () => {
    const edits = [hand(), hand({ id: "h2", startLine: 4, endLine: 3, before: [], after: ["new"] })]
    expect(withoutHandEdits("a\nB\nc\nnew\n", edits)).toBe("a\nb\nc")
    expect(withoutHandEdits("a\nX\nc\n", [hand()])).toBeNull()
  })
})

/** A runner that answers from a table keyed by the joined args, recording every call. */
function fake(answers: Record<string, string | { exitCode: number; stderr?: string; stdout?: string }>) {
  const calls: string[][] = []
  const run: JjRunner = async (args) => {
    calls.push(args)
    const answer = answers[args.join(" ")]
    if (answer === undefined) return { exitCode: 1, stdout: "", stderr: `unexpected: ${args.join(" ")}` }
    if (typeof answer === "string") return { exitCode: 0, stdout: answer, stderr: "" }
    return { exitCode: answer.exitCode, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" }
  }
  return { run, calls }
}

const AT = "log -r @ --no-graph --color never -T change_id"
const BELOW = 'log -r trunk()..@- --no-graph --color never -T "x"'
const FILES = "diff -r @ --name-only --color never"
const SHOW = (rev: string) => `file show -r ${rev} -- root-file:"f.txt"`

describe("absorbGuard", () => {
  test("offers absorb when @ holds the hand edits and nothing else, above a reviewed change", async () => {
    const { run } = fake({ [AT]: "change-at\n", [BELOW]: "x", [FILES]: "f.txt\n", [SHOW("@")]: "a\nB\nc\n", [SHOW("@-")]: "a\nb\nc\n" })
    expect(await absorbGuard(run, [hand()])).toEqual({ ok: true, change: "change-at" })
  })

  test("refuses when the hand edits were made in another change than @", async () => {
    const { run } = fake({ [AT]: "elsewhere\n" })
    expect(await absorbGuard(run, [hand()])).toMatchObject({ ok: false })
  })

  test("refuses when @ is itself a reviewed change: it changes more than the hand edits", async () => {
    const { run } = fake({ [AT]: "change-at\n", [BELOW]: "x", [FILES]: "f.txt\n", [SHOW("@")]: "a\nB\nc\nmore\n", [SHOW("@-")]: "a\nb\nc\n" })
    expect(await absorbGuard(run, [hand()])).toEqual({ ok: false, reason: "@ changes f.txt beyond the hand edits" })
    const other = fake({ [AT]: "change-at\n", [BELOW]: "x", [FILES]: "g.txt\n" })
    expect(await absorbGuard(other.run, [hand()])).toEqual({ ok: false, reason: "@ changes g.txt beyond the hand edits" })
  })

  test("refuses with nothing below @ to absorb into", async () => {
    const { run } = fake({ [AT]: "change-at\n", [BELOW]: "" })
    expect(await absorbGuard(run, [hand()])).toMatchObject({ ok: false, reason: "No reviewed change below @ to absorb into" })
  })

  test("a refused guard runs no absorb and toasts why", async () => {
    const { run, calls } = fake({ [AT]: "elsewhere\n" })
    const toasts: string[] = []
    const ran = await runAbsorbHandEdits({
      getState: () => ({ appMode: "local", source: "local" }),
      edits: createEditsState(),
      toast: { show: (m) => void toasts.push(m) },
      refresh: async () => {},
      render: () => {},
      run,
    })
    expect(ran).toBe(false)
    expect(calls.some((args) => args[0] === "absorb")).toBe(false)
  })
})

// The caller's jj config could sign, colour or alias trunk() elsewhere; the scratch repo gets its own.
const ENV = ["JJ_CONFIG", "JJ_USER", "JJ_EMAIL"] as const
const saved = new Map(ENV.map((name) => [name, process.env[name]]))
let scratch = ""
let root = ""

describe("in a jj repo", () => {
  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "riff-absorb-"))
    root = join(scratch, "repo")
    const config = join(scratch, "config.toml")
    await writeFile(config, `[revset-aliases]\n"trunk()" = "base"\n`)
    process.env.JJ_CONFIG = config
    process.env.JJ_USER = "t"
    process.env.JJ_EMAIL = "t@t"
    const jj = (args: string[]) => $`jj ${args}`.cwd(root).quiet()
    await $`jj git init ${root}`.quiet()
    await writeFile(join(root, "f.txt"), "a\nb\nc\n")
    await jj(["commit", "-m", "zero"])
    await jj(["bookmark", "create", "base", "-r", "@-"])
    await writeFile(join(root, "f.txt"), "a\nb2\nc\n")
    await jj(["commit", "-m", "reviewed"])
    // ge's hand edit, in a change of its own above the reviewed one.
    await writeFile(join(root, "f.txt"), "a\nb3\nc\n")
  })

  afterAll(async () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(scratch, { recursive: true, force: true })
  })

  test("ga absorbs the hand edit into the reviewed change, drops its mark and refreshes", async () => {
    const run = jjIn(root)
    const change = (await run(["log", "-r", "@", "--no-graph", "-T", "change_id"])).stdout.trim()
    const edit = hand({ base: change, before: ["b2"], after: ["b3"] })
    const edits = createEditsState(() => [edit])
    await edits.load()
    const toasts: string[] = []
    const deleted: string[] = []
    let refreshed = false
    const ran = await runAbsorbHandEdits({
      getState: () => ({ appMode: "local", source: "local" }),
      edits,
      toast: { show: (m) => void toasts.push(m) },
      refresh: async () => {
        refreshed = true
      },
      render: () => {},
      run,
      deleteEdit: async (_, id) => void deleted.push(id),
    })
    expect(toasts).toEqual(["Absorbed into reviewed · jj undo reverts it"])
    expect(ran).toBe(true)
    expect(refreshed).toBe(true)
    expect(deleted).toEqual([edit.id])
    expect(edits.list()).toEqual([])
    expect((await run(["file", "show", "-r", "@-", "f.txt"])).stdout).toBe("a\nb3\nc\n")
  })
})
