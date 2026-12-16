import { describe, expect, test } from "bun:test"
import { createInitialState, type AppState } from "../../state"
import { DiffLineMapping } from "../../vim-diff/line-mapping"
import { createCursorState } from "../../vim-diff/cursor-state"
import type { DiffFile } from "../../utils/diff-parser"
import type { PrInfo } from "../../providers/github/types"
import type { ExecOutcome } from "../agent-threads/start-session"
import { createToastState } from "../toast/state"
import { createEditWorkspaceLock } from "../edits/workspace-lock"
import { editWorkspaceDir } from "../edits/workspace"
import { handleDiffFileInEditor, handleOpenFileAtLine, handleOpenPathInTmuxWindow, type ExternalToolsContext, type ExternalToolsIo } from "./handlers"
import { NO_CHECKOUT } from "./checkout"

const HEAD = "a".repeat(40)
const WS = editWorkspaceDir("/src/r", "r")
const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })

const file: DiffFile = {
  filename: "src/greet.ts",
  additions: 1,
  deletions: 1,
  status: "modified",
  content: `diff --git a/src/greet.ts b/src/greet.ts
--- a/src/greet.ts
+++ b/src/greet.ts
@@ -1,1 +1,1 @@
-hi
+hello`,
}

const prInfo = { number: 7, owner: "o", repo: "r", headRef: "feat/x", baseRef: "main" } as PrInfo

interface Setup {
  mode: "pr" | "local"
  /** Paths that exist on disk. */
  files: string[]
  /** riff's own directory. */
  cwd?: string
  /** What `jj workspace root` answers there; null: not a repo. */
  root?: string | null
  /** riff's git HEAD. */
  ownHead?: string
  /** The PR's clone; null: none found. */
  clone?: string | null
  fork?: boolean
}

function setup(opts: Setup) {
  const calls: string[] = []
  const spawned: { argv: string[]; cwd: string }[] = []
  const windows: { path: string; cwd?: string; removeWhenClosed?: boolean }[] = []
  const panes: { argv: string[]; cwd?: string }[] = []
  const exists = (path: string) => opts.files.includes(path) || path === WS
  const exec = async (argv: string[], cwd: string): Promise<ExecOutcome> => {
    calls.push(`${cwd}: ${argv.join(" ")}`)
    const line = argv.join(" ")
    if (line.startsWith("jj workspace root --name default")) return ok("/src/r\n")
    if (line.startsWith("jj workspace root")) return opts.root === null ? { code: 1, stdout: "", stderr: "no repo" } : ok(`${opts.root ?? "/repo"}\n`)
    if (line.startsWith("git rev-parse --show-toplevel")) return { code: 128, stdout: "", stderr: "" }
    if (line === "git rev-parse HEAD") return ok(`${opts.ownHead ?? "other"}\n`)
    if (argv[0] === "jj" && argv[1] === "log") return ok(HEAD)
    return ok()
  }
  const io: ExternalToolsIo = {
    checkout: {
      exec,
      exists,
      cwd: opts.cwd ?? "/repo/sub",
      editWorkspace: {
        findClone: async () => (opts.clone === undefined ? "/src/r" : opts.clone),
        exec,
        exists,
        lock: createEditWorkspaceLock(),
      },
    },
    spawn: async (argv, cwd) => {
      spawned.push({ argv, cwd })
    },
    tmuxWindow: async (path, _line, o = {}) => {
      windows.push({ path, cwd: o.cwd, removeWhenClosed: o.removeWhenClosed })
      return { ok: true }
    },
    tmuxPane: async (argv, o = {}) => {
      panes.push({ argv, cwd: o.cwd })
      return { ok: true }
    },
    insideTmux: () => true,
    fetchHead: async () => ({ ok: true, content: "snapshot" }),
    fileVersions: async () => ({ ok: true, old: "hi\n", new: "hello\n" }),
  }
  const pr = opts.mode === "pr" ? { ...prInfo, ...(opts.fork ? { headRepoOwner: "someone" } : {}) } : null
  const state: AppState = { ...createInitialState([file], [], "gh:o/r#7", "", null, null, [], opts.mode, pr), focusedPanel: "diff" }
  const toast = createToastState()
  const toasts: string[] = []
  const mapping = new DiffLineMapping([file], "all")
  const ctx: ExternalToolsContext = {
    getState: () => state,
    setState: () => {},
    getVimState: () => ({ ...createCursorState(), line: 1 }),
    getLineMapping: () => mapping,
    render: () => {
      const now = toast.current()?.message
      if (now && toasts.at(-1) !== now) toasts.push(now)
    },
    toast,
    suspendRenderer: () => {},
    resumeRenderer: () => {},
    getHeadSha: () => (opts.mode === "pr" ? HEAD : ""),
    options: {},
    io,
  }
  return { ctx, calls, spawned, windows, panes, toasts }
}

describe("gf on a PR with a clone", () => {
  test("opens the file in the edit workspace at the head, nvim's cwd that workspace; its change abandoned after", async () => {
    const s = setup({ mode: "pr", files: [`${WS}/docs/b.md`] })
    await handleOpenFileAtLine(s.ctx, ["docs/a.md", "docs/b.md"], 3)
    expect(s.spawned).toHaveLength(1)
    expect(s.spawned[0]!.argv.slice(-2)).toEqual(["+3", `${WS}/docs/b.md`])
    expect(s.spawned[0]!.cwd).toBe(WS)
    const inWs = s.calls.filter((c) => c.startsWith(`${WS}:`)).map((c) => c.slice(WS.length + 2))
    expect(inWs.some((c) => c.startsWith("jj new"))).toBe(true)
    expect(inWs.at(-1)).toBe("jj abandon @")
  })

  test("gF: a tmux window in the edit workspace, its change left for the window", async () => {
    const s = setup({ mode: "pr", files: [`${WS}/docs/a.md`] })
    await handleOpenPathInTmuxWindow(s.ctx, ["docs/a.md"], 2)
    expect(s.windows).toEqual([{ path: `${WS}/docs/a.md`, cwd: WS, removeWhenClosed: undefined }])
    expect(s.calls.some((c) => c.endsWith("jj abandon @"))).toBe(false)
  })
})

describe("gd on a PR with a clone", () => {
  test("the new side is the edit workspace's file, the diff run there", async () => {
    const s = setup({ mode: "pr", files: [`${WS}/src/greet.ts`] })
    await handleDiffFileInEditor(s.ctx)
    expect(s.spawned).toHaveLength(1)
    expect(s.spawned[0]!.argv).toContain(`${WS}/src/greet.ts`)
    expect(s.spawned[0]!.cwd).toBe(WS)
    expect(s.toasts.some((t) => t.includes(NO_CHECKOUT))).toBe(false)
  })

  test("gD: the tmux pane opens in the edit workspace", async () => {
    const s = setup({ mode: "pr", files: [`${WS}/src/greet.ts`] })
    await handleDiffFileInEditor(s.ctx, { tmux: true })
    expect(s.panes).toHaveLength(1)
    expect(s.panes[0]!.argv).toContain(`${WS}/src/greet.ts`)
    expect(s.panes[0]!.cwd).toBe(WS)
  })
})

describe("riff's own checkout", () => {
  test("local mode started in a subdirectory: the file at the repo root, absolute, nvim's cwd the root", async () => {
    const s = setup({ mode: "local", cwd: "/repo/sub", root: "/repo", files: ["/repo/docs/a.md"] })
    await handleOpenFileAtLine(s.ctx, ["docs/a.md"], 0)
    expect(s.spawned).toEqual([{ argv: expect.arrayContaining(["/repo/docs/a.md"]), cwd: "/repo" }])
  })

  test("a PR with no clone, checked out at the head in riff's repo: the real file there", async () => {
    const s = setup({ mode: "pr", clone: null, root: "/repo", ownHead: HEAD, files: ["/repo/src/greet.ts"] })
    await handleDiffFileInEditor(s.ctx)
    expect(s.spawned[0]!.argv).toContain("/repo/src/greet.ts")
    expect(s.spawned[0]!.cwd).toBe("/repo")
  })

  test("a fork's PR, not at its head here: a snapshot, and the toast says there is no checkout", async () => {
    const s = setup({ mode: "pr", fork: true, root: "/repo", files: ["/repo/src/greet.ts"] })
    await handleOpenPathInTmuxWindow(s.ctx, ["src/greet.ts"])
    expect(s.windows).toHaveLength(1)
    expect(s.windows[0]!.path).toContain("riff-view-")
    expect(s.windows[0]!.removeWhenClosed).toBe(true)
    expect(s.toasts.at(-1)).toBe(`Opened src/greet.ts in tmux: ${NO_CHECKOUT}`)
    expect(s.calls.some((c) => c.includes("jj new"))).toBe(false)
  })

  test("gD with no checkout: the new side a snapshot too, said in the toast", async () => {
    const s = setup({ mode: "pr", clone: null, root: "/repo", files: [] })
    await handleDiffFileInEditor(s.ctx, { tmux: true })
    expect(s.panes[0]!.argv.every((arg) => !arg.startsWith("/repo/"))).toBe(true)
    expect(s.toasts.at(-1)).toContain(NO_CHECKOUT)
  })
})
