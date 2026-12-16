import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { editFiles } from "../../storage/edits"
import type { ExecOutcome } from "../agent-threads/start-session"
import { editsFromHunks } from "./capture"
import { captureLocalEdit, capturePrEdit, captureToast, takeEditsOut, writeEditsInto, type EditorFor } from "./open"
import type { Edit } from "./types"
import { originHead } from "./workspace"
import { createEditWorkspaceLock } from "./workspace-lock"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function tempDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "riff-edits-open-"))
  roots.push(root)
  return root
}

const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })
const SOURCE = "gh:o/r#7"
const HEAD = "h".repeat(40)
const PATH = "src/foo.ts"
const pr = { owner: "o", repo: "r", headRef: "feat" }

const edit = (startLine: number, before: string[], after: string[], extra: Partial<Edit> = {}): Edit => ({
  ...editsFromHunks([{ startLine, endLine: startLine + before.length - 1, before, after }], { kind: "pending", path: PATH, base: HEAD })[0]!,
  ...extra,
})

describe("writeEditsInto / takeEditsOut", () => {
  const base = ["a", "b", "c", "d"]
  const edits = [edit(2, ["b"], ["B", "B2"]), edit(4, [], ["new"]), edit(4, ["d"], [])]

  test("writes edits that fit and leaves the rest aside", () => {
    const misfit = edit(1, ["zzz"], ["y"])
    const result = writeEditsInto(base, [...edits.slice(0, 2), misfit])
    expect(result.lines).toEqual(["a", "B", "B2", "c", "new", "d"])
    expect(result.aside).toEqual([misfit])
  })

  test("taking them out of the file gives the text before them back", () => {
    const written = writeEditsInto(base, [edits[0]!, edits[2]!]).lines
    expect(written).toEqual(["a", "B", "B2", "c"])
    const out = takeEditsOut(written, [edits[0]!, edits[2]!])
    expect(out.lines).toEqual(base)
    expect(out.forgotten).toEqual([])
  })

  test("an edit whose lines changed again is forgotten, and its lines stay", () => {
    const out = takeEditsOut(["a", "X", "B2", "c"], [edits[0]!])
    expect(out.lines).toEqual(["a", "X", "B2", "c"])
    expect(out.forgotten).toEqual([edits[0]!])
  })
})

/** A clone and edit workspace on disk, and a jj that resets the file to the head on `jj new`. */
async function prSetup(headText: string, opts: { exists?: boolean } = {}) {
  const home = await tempDir()
  const root = await tempDir()
  const clone = join(root, "r")
  const workspace = join(root, "agents", "r-riff-edits")
  const file = join(workspace, PATH)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, "whatever a failed apply left\n")
  const calls: string[] = []
  const deps = {
    findClone: async () => clone,
    exists: () => opts.exists ?? true,
    lock: createEditWorkspaceLock(),
    exec: async (argv: string[], cwd: string) => {
      calls.push(`${cwd === workspace ? "ws" : cwd === clone ? "clone" : cwd}: ${argv.join(" ")}`)
      if (argv[1] === "workspace" && argv[2] === "root") return ok(clone)
      if (argv[1] === "log") return ok(HEAD)
      if (argv[1] === "new" || argv[2] === "add") await writeFile(file, headText)
      if (argv[1] === "abandon") await writeFile(file, headText)
      return ok()
    },
  }
  const files = editFiles(home)
  return { home, workspace, file, calls, deps, files }
}

const writing = (text: string, seen?: { text?: string; cwd?: string }): EditorFor => (absolute, cwd) => async () => {
  if (seen) {
    seen.text = await readFile(absolute, "utf8")
    seen.cwd = cwd
  }
  await writeFile(absolute, text)
}

describe("capturePrEdit", () => {
  test("opens the file in the edit workspace reset to the head, keeps the hunks as pending edits, then abandons @", async () => {
    const s = await prSetup("a\nb\nc\n")
    const seen: { text?: string; cwd?: string } = {}
    const outcome = await capturePrEdit(
      { source: SOURCE, files: s.files, pr, head: HEAD, path: PATH, editor: writing("a\nB\nc\nd\n", seen) },
      s.deps
    )
    expect(outcome.kind).toBe("kept")
    expect(seen).toEqual({ text: "a\nb\nc\n", cwd: s.workspace })
    expect(s.calls).toEqual([
      "clone: jj workspace root --name default --ignore-working-copy",
      `clone: jj log --ignore-working-copy --no-graph -r ${originHead(pr)} -T commit_id`,
      "ws: jj workspace update-stale",
      `ws: jj new ${originHead(pr)}`,
      "ws: jj workspace update-stale",
      "ws: jj abandon @",
    ])
    const stored = await s.files.loadEdits(SOURCE)
    expect(stored.map((e) => [e.kind, e.base, e.startLine, e.endLine, e.before, e.after])).toEqual([
      ["pending", HEAD, 2, 2, ["b"], ["B"]],
      ["pending", HEAD, 4, 3, [], ["d"]],
    ])
    expect(captureToast(outcome)).toEqual({ message: `2 edits kept in ${PATH}`, variant: "success" })
  })

  test("pending edits are in the opened file; editing again replaces them, reverting drops them; stale ones stay", async () => {
    const s = await prSetup("a\nb\nc\n")
    const current = edit(2, ["b"], ["B"])
    const stale = edit(3, ["c"], ["C"], { base: "old" })
    await s.files.writeEdit(SOURCE, current)
    await s.files.writeEdit(SOURCE, stale)

    const seen: { text?: string } = {}
    const again = await capturePrEdit({ source: SOURCE, files: s.files, pr, head: HEAD, path: PATH, editor: writing("a\nBB\nc\n", seen) }, s.deps)
    expect(seen.text).toBe("a\nB\nc\n")
    expect(again.kind === "kept" && again.removed.map((e) => e.id)).toEqual([current.id])
    let stored = await s.files.loadEdits(SOURCE)
    expect(stored.map((e) => [e.base, e.after])).toEqual([
      [HEAD, ["BB"]],
      ["old", ["C"]],
    ])

    const reverted = await capturePrEdit({ source: SOURCE, files: s.files, pr, head: HEAD, path: PATH, editor: writing("a\nb\nc\n") }, s.deps)
    stored = await s.files.loadEdits(SOURCE)
    expect(stored.map((e) => e.base)).toEqual(["old"])
    expect(captureToast(reverted)).toEqual({ message: `Edits in ${PATH} dropped`, variant: "info" })
  })

  test("a workspace that cannot be reset opens nothing and keeps nothing", async () => {
    const s = await prSetup("a\n")
    let opened = false
    const outcome = await capturePrEdit(
      { source: SOURCE, files: s.files, pr, head: "not-the-remote", path: PATH, editor: () => async () => void (opened = true) },
      { ...s.deps, exec: async (argv, cwd) => (argv[1] === "git" ? { code: 1, stdout: "", stderr: "offline" } : s.deps.exec(argv, cwd)) }
    )
    expect(outcome).toEqual({ kind: "failed", reason: "jj git fetch failed: offline", opened: false })
    expect(opened).toBe(false)
    expect(s.calls.some((c) => c.includes("abandon"))).toBe(false)
  })

  test("an editor that fails keeps nothing, and @ is still abandoned", async () => {
    const s = await prSetup("a\n")
    const outcome = await capturePrEdit(
      { source: SOURCE, files: s.files, pr, head: HEAD, path: PATH, editor: () => async () => { throw new Error("tmux: no server") } },
      s.deps
    )
    expect(outcome).toEqual({ kind: "failed", reason: "tmux: no server", opened: true })
    expect(s.calls.at(-1)).toBe("ws: jj abandon @")
    expect(await s.files.loadEdits(SOURCE)).toEqual([])
  })

  test("a second ge waits for the first to close its editor", async () => {
    const s = await prSetup("a\n")
    let closeFirst!: () => void
    const order: string[] = []
    const first = capturePrEdit(
      {
        source: SOURCE, files: s.files, pr, head: HEAD, path: PATH,
        editor: (absolute) => async () => {
          order.push("first open")
          await new Promise<void>((resolve) => (closeFirst = resolve))
          await writeFile(absolute, "a\nfirst\n")
          order.push("first closed")
        },
      },
      s.deps
    )
    let waited = false
    const second = capturePrEdit(
      {
        source: SOURCE, files: s.files, pr, head: HEAD, path: "other.ts",
        editor: () => async () => void order.push("second open"),
        onWait: () => (waited = true),
      },
      s.deps
    )
    while (!closeFirst) await new Promise((resolve) => setTimeout(resolve, 1))
    expect(waited).toBe(true)
    expect(order).toEqual(["first open"])
    closeFirst()
    await Promise.all([first, second])
    expect(order).toEqual(["first open", "first closed", "second open"])
    // Each ran its own reset and abandon, one after the other.
    expect(s.calls.filter((c) => c.includes("jj new") || c.includes("abandon"))).toEqual([
      `ws: jj new ${originHead(pr)}`,
      "ws: jj abandon @",
      `ws: jj new ${originHead(pr)}`,
      "ws: jj abandon @",
    ])
  })
})

/** A jj working copy in a temp dir: `@` is `change` until `jj new` makes it `fresh` and empty. */
async function localSetup(text: string, at: { change: string; empty: boolean }) {
  const home = await tempDir()
  const root = await tempDir()
  const file = join(root, PATH)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
  const calls: string[] = []
  let current = { ...at }
  const deps = {
    cwd: join(root, "src"),
    exec: async (argv: string[]) => {
      calls.push(argv.join(" "))
      if (argv[1] === "log") return ok(`${current.change} ${current.empty}\n`)
      if (argv[1] === "workspace") return ok(`${root}\n`)
      if (argv[1] === "new") current = { change: "fresh", empty: true }
      return ok()
    },
  }
  return { home, root, file, calls, deps, files: editFiles(home) }
}

describe("captureLocalEdit", () => {
  test("@ is a reviewed change: asked; yes runs jj new, reloads, and the edits are made in the new change", async () => {
    const s = await localSetup("a\nb\n", { change: "reviewed", empty: false })
    let asked = 0
    let reloaded = 0
    const outcome = await captureLocalEdit(
      {
        source: SOURCE, files: s.files, path: PATH, editor: writing("a\nB\n"),
        confirmNewChange: async () => (asked++, true),
        reload: async () => void reloaded++,
      },
      s.deps
    )
    expect([asked, reloaded]).toEqual([1, 1])
    expect(s.calls.filter((c) => c === "jj new")).toEqual(["jj new"])
    expect(outcome.kind).toBe("kept")
    const stored = await s.files.loadEdits(SOURCE)
    expect(stored.map((e) => [e.kind, e.base, e.startLine, e.after])).toEqual([["hand", "fresh", 2, ["B"]]])
    expect(await readFile(s.file, "utf8")).toBe("a\nB\n")
  })

  test("no keeps @ as it is: the edits are only marked, in @", async () => {
    const s = await localSetup("a\nb\n", { change: "reviewed", empty: false })
    await captureLocalEdit(
      { source: SOURCE, files: s.files, path: PATH, editor: writing("a\nB\n"), confirmNewChange: async () => false, reload: async () => {} },
      s.deps
    )
    expect(s.calls.includes("jj new")).toBe(false)
    expect((await s.files.loadEdits(SOURCE)).map((e) => e.base)).toEqual(["reviewed"])
  })

  test("an empty @, or one holding earlier hand edits, is not asked about; earlier edits of the file stay one set", async () => {
    const s = await localSetup("a\nb\nc\n", { change: "mine", empty: true })
    const never = async () => {
      throw new Error("asked")
    }
    await captureLocalEdit({ source: SOURCE, files: s.files, path: PATH, editor: writing("a\nB\nc\n"), confirmNewChange: never, reload: async () => {} }, s.deps)

    const again = await localSetup("", { change: "mine", empty: false })
    const files = s.files
    // Same store, @ now holds the first edit: a second capture is not asked about and keeps both edits.
    await writeFile(again.file, "a\nB\nc\n")
    const outcome = await captureLocalEdit(
      { source: SOURCE, files, path: PATH, editor: writing("a\nB\nc\nd\n"), confirmNewChange: never, reload: async () => {} },
      again.deps
    )
    expect(outcome.kind === "kept" && outcome.kept.length).toBe(2)
    const stored = await files.loadEdits(SOURCE)
    expect(stored.map((e) => [e.startLine, e.endLine, e.before, e.after])).toEqual([
      [2, 2, ["b"], ["B"]],
      [4, 3, [], ["d"]],
    ])
  })

  test("a stale @ is updated first, and the edits are made in jj's @, never at git's HEAD", async () => {
    const s = await localSetup("a\n", { change: "mine", empty: true })
    let stale = true
    const calls: string[] = []
    const deps = {
      cwd: s.deps.cwd,
      exec: async (argv: string[]) => {
        calls.push(argv.join(" "))
        if (argv[0] === "git") return ok(`${s.root}\nabc123\n`)
        if (argv[1] === "log" && stale) return { code: 1, stdout: "", stderr: "Error: The working copy is stale (not updated since operation 33a7e9823338).\n" }
        if (argv[2] === "update-stale") return (stale = false), ok()
        return s.deps.exec(argv)
      },
    }
    await captureLocalEdit(
      { source: SOURCE, files: s.files, path: PATH, editor: writing("A\n"), confirmNewChange: async () => { throw new Error("asked") }, reload: async () => {} },
      deps
    )
    expect(calls).toContain("jj workspace update-stale")
    expect(calls.some((c) => c.startsWith("git"))).toBe(false)
    expect((await s.files.loadEdits(SOURCE)).map((e) => [e.kind, e.base])).toEqual([["hand", "mine"]])
  })

  test("a stale @ that update-stale cannot fix stops before the editor, in one line", async () => {
    const s = await localSetup("a\n", { change: "mine", empty: true })
    const deps = {
      cwd: s.deps.cwd,
      exec: async (argv: string[]) =>
        argv[2] === "update-stale"
          ? { code: 1, stdout: "", stderr: "Error: Could not update the working copy\n" }
          : argv[0] === "jj"
            ? { code: 1, stdout: "", stderr: "Error: The working copy is stale (not updated since operation 33a7e9823338).\n" }
            : ok(`${s.root}\nabc123\n`),
    }
    let opened = false
    const outcome = await captureLocalEdit(
      { source: SOURCE, files: s.files, path: PATH, editor: () => async () => void (opened = true), confirmNewChange: async () => false, reload: async () => {} },
      deps
    )
    expect(outcome).toEqual({
      kind: "failed",
      reason: "the working copy is stale: jj workspace update-stale failed: Could not update the working copy",
      opened: false,
    })
    expect(opened).toBe(false)
    expect(captureToast(outcome)?.message.split("\n")).toHaveLength(1)
  })

  test("git has no change to start: never asked, edits made at HEAD", async () => {
    const s = await localSetup("a\n", { change: "x", empty: false })
    const deps = {
      cwd: s.deps.cwd,
      exec: async (argv: string[]) =>
        argv[0] === "jj" ? { code: 1, stdout: "", stderr: "no jj repo" } : ok(`${s.root}\nabc123\n`),
    }
    await captureLocalEdit(
      { source: SOURCE, files: s.files, path: PATH, editor: writing("A\n"), confirmNewChange: async () => { throw new Error("asked") }, reload: async () => {} },
      deps
    )
    expect((await s.files.loadEdits(SOURCE)).map((e) => [e.kind, e.base])).toEqual([["hand", "abc123"]])
  })
})
