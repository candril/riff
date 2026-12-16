import { afterAll, afterEach, expect, test } from "bun:test"
import { KeyEvent, parseKeypress } from "@opentui/core"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { prInfo } from "../testing/pr-info"
import { editFiles } from "../storage/edits"
import type { ExternalToolsContext } from "../features/external-tools/handlers"
import type { KeepEditsContext } from "../features/edits/ge"
import type { ApplyEditsContext } from "../features/edits/apply-handler"
import type { ExecOutcome } from "../features/agent-threads/start-session"
import { EDITS_COMMIT_MESSAGE } from "../features/edits/apply"
import { originHead } from "../features/edits/workspace"

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 const a = 1
-const b = 2
+const b = 3
 const c = 4
 const d = 5
`
const HEAD_TEXT = "const a = 1\nconst b = 3\nconst c = 4\nconst d = 5\n"
const HEAD = "h".repeat(40)
const PR = prInfo("", { owner: "dg", repo: "shop", number: 7, headRef: "feat/x", url: "https://github.com/dg/shop/pull/7", author: "me" })
const SOURCE = "gh:dg/shop#7"
const REMOTE = originHead(PR)
const LOCAL = 'bookmarks(exact:"feat/x")'

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

const ok = (stdout = ""): ExecOutcome => ({ code: 0, stdout, stderr: "" })

/** Until `done` holds, giving the promise chains a key starts a turn each time. */
async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 1))
  if (!done()) throw new Error(`never: ${what}`)
}

test("ge on a PR keeps the edit, the diff draws it, and Apply absorbs it on your own PR and pushes, leaving no edits", async () => {
  const home = await mkdtemp(join(tmpdir(), "riff-edits-flow-home-"))
  const root = await mkdtemp(join(tmpdir(), "riff-edits-flow-"))
  roots.push(home, root)
  const clone = join(root, "shop")
  const workspace = join(root, "agents", "shop-riff-edits")
  const file = join(workspace, "src/a.ts")
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, HEAD_TEXT)

  // One jj for both: ge's reset and abandon, apply's batch. Every call is kept, by where it ran.
  const calls: string[] = []
  const exec = async (argv: string[], cwd: string): Promise<ExecOutcome> => {
    // Whether a read skips the working copy is workspace.test.ts's to check; here it is the same call.
    const cmd = argv.slice(1).filter((arg) => arg !== "--ignore-working-copy").join(" ")
    calls.push(`${cwd === workspace ? "ws" : cwd === clone ? "clone" : cwd}: ${cmd}`)
    if (cmd === "workspace root --name default") return ok(`${clone}\n`)
    if (cmd.startsWith(`log --no-graph -r ${REMOTE}..`)) return ok(`cccc3333\tfeat: x\n`)
    if (cmd.startsWith(`log --no-graph -r ${REMOTE} `) || cmd.startsWith(`log --no-graph -r ${LOCAL} `)) return ok(`${HEAD}\n`)
    if (cmd.startsWith("log --no-graph -r @ -T empty")) return ok("true\n")
    if (cmd.startsWith("op log")) return ok("op1\n")
    // ge's reset and abandon leave the head's text, as jj would.
    if (cmd.startsWith("new ") || cmd === "abandon @") await writeFile(file, HEAD_TEXT)
    return ok()
  }
  const files = editFiles(home)

  app = await mountApp(DIFF, { width: 120, height: 20, head: HEAD, loadEdits: () => files.loadEdits(SOURCE) })
  const mounted = app
  mounted.show({ appMode: "pr", prInfo: PR, source: SOURCE, focusedPanel: "diff" })
  const { ctx: render } = mounted

  const editorRuns: string[][] = []
  const keepEdits: KeepEditsContext = {
    getState: render.getState,
    getHeadSha: () => HEAD,
    edits: mounted.edits,
    files,
    confirm: mounted.confirm,
    reload: async () => {},
    toast: mounted.toast,
    render: mounted.render,
    suspendRenderer: () => {},
    resumeRenderer: () => {},
    workspace: { findClone: async () => clone, exec, exists: () => true },
    local: { exec, cwd: root },
    // nvim: the reader changes line 3 and quits.
    spawnEditor: async (argv) => {
      editorRuns.push(argv)
      const path = argv.at(-1)!
      await writeFile(path, (await readFile(path, "utf8")).replace("const c = 4", "const c = 40"))
    },
    tmuxWindow: async () => ({ ok: false, error: "no tmux in tests" }),
    editorCommand: () => "nvim",
  }
  const applyEditsContext: ApplyEditsContext = {
    target: async () => ({ owner: "dg", repo: "shop", number: 7, url: PR.url, headRef: "feat/x", fork: null, own: true }),
    source: () => SOURCE,
    edits: mounted.edits,
    store: files,
    syncPreview: mounted.syncPreview,
    confirm: mounted.confirm,
    toast: mounted.toast,
    render: mounted.render,
    afterPush: async () => {},
    deps: {
      findClone: async () => clone,
      exec,
      exists: () => true,
      readFile: async (path) => readFile(path, "utf8").catch(() => null),
      writeFile: async (path, text) => writeFile(path, text),
      checkouts: async () => [],
    },
  }
  const keys = keysOn(mounted, {
    externalToolsContext: {
      getState: render.getState,
      setState: render.setState,
      getVimState: () => keys.vimState(),
      getLineMapping: render.getLineMapping,
      render: mounted.render,
      toast: mounted.toast,
      suspendRenderer: () => {},
      resumeRenderer: () => {},
      getHeadSha: () => HEAD,
      options: {},
      keepEdits,
    } as ExternalToolsContext,
    applyEditsContext,
  })
  const press = (sequence: string) =>
    mounted.setup.renderer.keyInput.emit("keypress", new KeyEvent(parseKeypress(sequence, { useKittyKeyboard: true })!))
  const lineOf = (n: number) => render.getLineMapping().findVisualLineForFileLine("src/a.ts", n)!

  // ge on line 3.
  keys.setVim({ ...keys.vimState(), line: lineOf(3) })
  press("g")
  press("e")
  await until(() => mounted.edits.list().length === 1, "the edit is kept")
  expect(editorRuns).toEqual([["nvim", "+3", file]])
  expect(calls.splice(0)).toEqual([
    "clone: workspace root --name default",
    `clone: log --no-graph -r ${REMOTE} -T commit_id`,
    "ws: workspace update-stale",
    `ws: new ${REMOTE}`,
    "ws: workspace update-stale",
    "ws: abandon @",
  ])
  expect(await files.loadEdits(SOURCE)).toMatchObject([{ kind: "pending", base: HEAD, startLine: 3, before: ["const c = 4"], after: ["const c = 40"] }])

  // Drawn: the sign, the ghost row below line 3, the header's count.
  mounted.render()
  const drawn = (await mounted.frame()).split("\n")
  expect(drawn[0]).toContain("✎ 1")
  const ghost = drawn.findIndex((row) => row.includes("const c = 40"))
  expect(ghost).toBeGreaterThan(drawn.findIndex((row) => row.includes("const c = 4 ")))
  expect(drawn.some((row) => row.includes("✎"))).toBe(true)

  // Apply from the sync preview's Edits section, yes to the push.
  mounted.syncPreview.show("edits")
  mounted.render()
  press("\r")
  await until(() => mounted.confirm.dialog() !== null, "the push confirm")
  expect(mounted.confirm.dialog()?.title).toBe("Push to feat/x?")
  press("y")
  await until(() => !mounted.syncPreview.applying(), "the apply to finish")

  expect(calls.filter((c) => c.startsWith("clone"))).toEqual(["clone: workspace root --name default", "clone: git fetch"])
  expect(calls.filter((c) => c.startsWith("ws: ") && !c.startsWith("ws: log") && !c.startsWith("ws: op log")).map((c) => c.slice(4))).toEqual([
    "workspace update-stale",
    `new ${REMOTE}`,
    `describe -m ${EDITS_COMMIT_MESSAGE}`,
    `absorb --from @ --into trunk()..${LOCAL}`,
    "abandon @",
    "bookmark set feat/x -r @-",
    "git push -b exact:feat/x",
  ])
  expect(mounted.syncPreview.status()).toEqual({ tone: "done", text: "Pushed 1 edit to feat/x" })

  // Gone from the store, the state, the diff and the header.
  expect(await files.loadEdits(SOURCE)).toEqual([])
  expect(mounted.edits.list()).toEqual([])
  mounted.syncPreview.close()
  mounted.render()
  const after = (await mounted.frame()).split("\n")
  expect(after[0]).not.toContain("✎")
  expect(after.some((row) => row.includes("const c = 40"))).toBe(false)
})
