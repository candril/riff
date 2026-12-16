import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { editFiles } from "../../storage/edits"
import { setReviewKey } from "../../storage/review-key"
import type { PrInfo } from "../../providers/github/types"
import { createConfirmState } from "../confirm/state"
import { createToastState } from "../toast/state"
import { editsMode, openKeepingEdits, type KeepEditsContext } from "./ge"
import { createEditsState } from "./state"
import { createEditWorkspaceLock } from "./workspace-lock"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
const tempDir = async () => {
  const root = await mkdtemp(join(tmpdir(), "riff-edits-ge-"))
  roots.push(root)
  return root
}

const HEAD = "h".repeat(40)
const PATH = "src/foo.ts"
const prInfo = { owner: "o", repo: "r", number: 7, headRef: "feat" } as PrInfo
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" })

async function context(over: { appMode?: "pr" | "local"; source?: string; prInfo?: PrInfo | null; target?: string } = {}) {
  const home = await tempDir()
  const root = await tempDir()
  const clone = join(root, "r")
  const workspace = join(root, "agents", "r-riff-edits")
  const file = join(workspace, PATH)
  await mkdir(dirname(file), { recursive: true })
  const local = join(root, "local")
  await mkdir(join(local, "src"), { recursive: true })
  await writeFile(join(local, PATH), "a\nb\n")

  const files = editFiles(home)
  const source = over.source ?? "gh:o/r#7"
  const toast = createToastState()
  const confirm = createConfirmState()
  const spawned: { argv: string[]; cwd: string }[] = []
  const tmux: { path: string; line?: number; cwd?: string; close: () => void }[] = []
  const calls: string[] = []
  let suspended = 0
  const edits = createEditsState(() => files.loadEdits(source))
  const ctx: KeepEditsContext = {
    getState: () => ({ appMode: over.appMode ?? "pr", prInfo: over.prInfo === undefined ? prInfo : over.prInfo, source }),
    getHeadSha: () => HEAD,
    target: over.target,
    edits,
    files,
    confirm,
    reload: async () => void calls.push("reload"),
    toast,
    render: () => {},
    suspendRenderer: () => void suspended++,
    resumeRenderer: () => {},
    workspace: {
      findClone: async () => clone,
      exists: () => true,
      lock: createEditWorkspaceLock(),
      exec: async (argv) => {
        calls.push(argv.join(" "))
        if (argv[2] === "root") return ok(clone)
        if (argv[1] === "log") return ok(HEAD)
        if (argv[1] === "new") await writeFile(file, "a\nb\n")
        return ok()
      },
    },
    local: {
      cwd: local,
      exec: async (argv) => {
        calls.push(argv.join(" "))
        if (argv[1] === "log") return ok("reviewed false")
        if (argv[1] === "workspace") return ok(local)
        return ok()
      },
    },
    spawnEditor: async (argv, cwd) => {
      spawned.push({ argv, cwd })
      await writeFile(argv.at(-1)!, "a\nB\n")
    },
    tmuxWindow: async (path, line, opts) => {
      let close!: () => void
      const closed = new Promise<void>((resolve) => (close = resolve))
      tmux.push({ path, line, cwd: opts.cwd, close })
      return { ok: true, closed }
    },
    editorCommand: () => "nvim",
  }
  return { ctx, edits, files, toast, confirm, spawned, tmux, calls, workspace, file, local, suspended: () => suspended }
}

describe("editsMode", () => {
  test("a PR with its branch on origin keeps edits; a fork's does not", async () => {
    expect(editsMode((await context()).ctx)).toBe("pr")
    const fork = { ...prInfo, headRepoOwner: "someone" } as PrInfo
    expect(editsMode((await context({ prInfo: fork })).ctx)).toBeNull()
  })

  test("local mode keeps edits for this workspace's @ only, and only with a review store", async () => {
    setReviewKey("local-ge-test", { owner: "o", repo: "r", name: "feat" })
    expect(editsMode((await context({ appMode: "local", source: "local-ge-test" })).ctx)).toBe("local")
    expect(editsMode((await context({ appMode: "local", source: "local-ge-test", target: "abc" })).ctx)).toBeNull()
    expect(editsMode((await context({ appMode: "local", source: "unkeyed" })).ctx)).toBeNull()
    setReviewKey("local-ge-test", null)
  })
})

describe("openKeepingEdits", () => {
  test("ge on a PR: nvim at the line in the edit workspace, the edits kept and loaded, a toast", async () => {
    const c = await context()
    expect(await openKeepingEdits(c.ctx, PATH, 2)).toBe(true)
    expect(c.spawned).toEqual([{ argv: ["nvim", "+2", c.file], cwd: c.workspace }])
    expect(c.suspended()).toBe(1)
    expect(c.edits.list().map((e) => e.after)).toEqual([["B"]])
    expect(c.toast.current()).toEqual({ message: `1 edit kept in ${PATH}`, type: "success" })
    expect((await c.files.loadEdits("gh:o/r#7")).map((e) => e.after)).toEqual([["B"]])
  })

  test("an $EDITOR with flags runs as its words, and the editor starts only once the terminal is given up", async () => {
    const c = await context()
    let suspendSettled = false
    c.ctx.editorCommand = () => "nvim --clean"
    c.ctx.suspendRenderer = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      suspendSettled = true
    }
    const spawn = c.ctx.spawnEditor
    c.ctx.spawnEditor = async (argv, cwd) => {
      expect(suspendSettled).toBe(true)
      await spawn(argv, cwd)
    }
    await openKeepingEdits(c.ctx, PATH, 2)
    expect(c.spawned).toEqual([{ argv: ["nvim", "--clean", "+2", c.file], cwd: c.workspace }])
  })

  test("gE: kept only once the tmux window closes, and the workspace is held until then", async () => {
    const c = await context()
    const done = openKeepingEdits(c.ctx, PATH, 2, { tmux: true })
    while (c.tmux.length === 0) await new Promise((resolve) => setTimeout(resolve, 1))
    expect(c.tmux[0]).toMatchObject({ path: c.file, line: 2, cwd: c.workspace })
    expect(c.toast.current()?.message).toContain("edits are kept when it closes")
    expect(c.spawned).toEqual([])
    await writeFile(c.file, "a\nb\nc\n")
    expect(c.calls.includes("jj abandon @")).toBe(false)
    expect(await c.files.loadEdits("gh:o/r#7")).toEqual([])

    c.tmux[0]!.close()
    await done
    expect(c.calls.at(-1)).toBe("jj abandon @")
    expect((await c.files.loadEdits("gh:o/r#7")).map((e) => e.after)).toEqual([["c"]])
    expect(c.toast.current()?.message).toBe(`1 edit kept in ${PATH}`)
  })

  test("gE whose window does not open keeps nothing and says why", async () => {
    const c = await context()
    c.ctx.tmuxWindow = async () => ({ ok: false, error: "no server running" })
    await openKeepingEdits(c.ctx, PATH, 2, { tmux: true })
    expect(c.toast.current()).toEqual({ message: "Edit not opened: tmux: no server running", type: "error" })
    expect(c.calls.at(-1)).toBe("jj abandon @")
  })

  test("local: the confirm before jj new, answered yes", async () => {
    setReviewKey("local-ge-confirm", { owner: "o", repo: "r", name: "feat" })
    const c = await context({ appMode: "local", source: "local-ge-confirm" })
    const done = openKeepingEdits(c.ctx, PATH, 1)
    while (!c.confirm.dialog()) await new Promise((resolve) => setTimeout(resolve, 1))
    expect(c.confirm.dialog()?.title).toBe("New change for your edits?")
    expect(c.spawned).toEqual([])
    c.confirm.dialog()!.onConfirm()
    await done
    expect(c.confirm.dialog()).toBeNull()
    expect(c.calls).toContain("jj new")
    expect(c.calls).toContain("reload")
    expect(c.spawned).toEqual([{ argv: ["nvim", "+1", join(c.local, PATH)], cwd: c.local }])
    expect(await readFile(join(c.local, PATH), "utf8")).toBe("a\nB\n")
    setReviewKey("local-ge-confirm", null)
  })

  test("a review that keeps nothing leaves ge as it was", async () => {
    const c = await context({ prInfo: { ...prInfo, headRepoOwner: "fork" } as PrInfo })
    expect(await openKeepingEdits(c.ctx, PATH, 1)).toBe(false)
    expect(c.calls).toEqual([])
  })

  test("a PR with no clone leaves ge as it was", async () => {
    const c = await context()
    c.ctx.workspace = { ...c.ctx.workspace, findClone: async () => null }
    expect(await openKeepingEdits(c.ctx, PATH, 1)).toBe(false)
    expect(c.spawned).toEqual([])
  })
})
