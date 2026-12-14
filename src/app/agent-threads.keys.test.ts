import { afterEach, expect, test } from "bun:test"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { agentThread } from "../testing/agent-threads"
import { executeAction, type ActionHandlers } from "../features/action-menu/execute"
import { paletteCommandRunner } from "./palette-commands"
import type { Comment } from "../types"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`

const HUMAN: Comment = {
  id: "h1",
  filename: "src/greet.ts",
  line: 1,
  side: "RIGHT",
  body: "a human question",
  createdAt: "2026-01-01T00:00:00Z",
  status: "synced",
  author: "ana",
}

const at = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const })
const THREADS = [
  agentThread("a1", { anchor: at(2), state: "done", summary: "edited 1 file", messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "first agent ask" }] }),
  agentThread("a2", { anchor: at(4), state: "queued", messages: [{ author: "you", at: "2026-12-14T11:01:00Z", body: "second agent ask" }] }),
  agentThread("a3", { anchor: null, state: "failed", messages: [{ author: "you", at: "2026-12-14T11:02:00Z", body: "about the whole PR" }] }),
]

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

const handlers = new Proxy({} as ActionHandlers, {
  get: (_target, name) => () => {
    throw new Error(`the palette reached handlers.${String(name)}`)
  },
})

/** A PR with one human thread and three agent threads, the palette wired as app.ts wires it. */
async function agentApp() {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", comments: [HUMAN], selectedFileIndex: 0 })
  mounted.agentThreads.set(THREADS)
  let keys: ReturnType<typeof keysOn> | null = null
  keys = keysOn(mounted, {
    // What Ctrl-t reaches on its way to the human panel.
    getCommentScope: mounted.ctx.split.commentScope,
    threadPanelLayout: () => mounted.ctx.threadPanel.layout(),
    updateFileTreePanel: mounted.ctx.updateFileTreePanel,
    executeAction: (id) => {
      void executeAction(id, {
        state: mounted.ctx.getState(),
        setState: mounted.ctx.setState,
        render: mounted.render,
        toast: mounted.toast,
        filePicker: mounted.filePicker,
        commentsPicker: mounted.commentsPicker,
        occurrencePicker: mounted.occurrencePicker,
        marksPicker: mounted.marksPicker,
        commitPicker: mounted.commitPicker,
        actionMenu: mounted.actionMenu,
        linePeek: mounted.linePeek,
        feed: mounted.activityFeed,
        prInfoFilter: mounted.prInfoFilter,
        diffOptions: mounted.diffOptions,
        handlers,
        commandKeys: keys!.commandKeys,
        runCommand: paletteCommandRunner(keys!.keymap, null),
        reactionTarget: mounted.ctx.reactionTarget,
      })
    },
  })
  await mounted.frame()
  return { mounted, keys }
}

async function toggleFromPalette(mounted: NonNullable<typeof app>) {
  const { mockInput } = mounted.setup
  mockInput.pressKey("p", { ctrl: true })
  await mockInput.typeText("Toggle Agent Threads")
  mockInput.pressEnter()
  return mounted.frame()
}

test("the palette's Toggle Agent Threads opens the panel focused, the PR's own thread first; q closes it", async () => {
  const { mounted, keys } = await agentApp()
  const drawn = await toggleFromPalette(mounted)
  expect(mounted.agentThreads.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  expect(drawn).toContain("agent threads")
  expect(drawn).toContain("✓ done · edited 1 file")
  expect(drawn).toContain("◷ queued")
  expect(drawn.indexOf("about the whole PR")).toBeLessThan(drawn.indexOf("first agent ask"))

  mounted.setup.mockInput.pressKey("q")
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})

test("j and k walk the agent threads, held at the ends, and the diff's cursor stays", async () => {
  const { mounted, keys } = await agentApp()
  await toggleFromPalette(mounted)
  const line = mounted.ctx.getVimState().line
  const press = (key: string) => mounted.setup.mockInput.pressKey(key)
  press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  press("j")
  press("j")
  press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(2)
  press("k")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  expect(mounted.ctx.getVimState().line).toBe(line)
})

test("Ctrl-t opens the human panel in the agent panel's place, and toggling the agent one closes the human one", async () => {
  const { mounted, keys } = await agentApp()
  await toggleFromPalette(mounted)
  mounted.setup.mockInput.pressKey("t", { ctrl: true })
  const human = await mounted.frame()
  expect(mounted.ctx.getState().inlineCommentOverlay.open).toBe(true)
  expect(human).toContain("a human question")
  expect(human).not.toContain("first agent ask")

  const agent = await toggleFromPalette(mounted)
  expect(mounted.ctx.getState().inlineCommentOverlay.open).toBe(false)
  expect(mounted.agentThreads.open()).toBe(true)
  expect(agent).toContain("first agent ask")
  expect(agent).not.toContain("a human question")
  // The agent threads never joined the review's comments: the human panel and sync see only the human one.
  expect(mounted.ctx.getState().comments.map((c) => c.id)).toEqual(["h1"])
})

test("outside a PR the toggle opens nothing", async () => {
  const { mounted, keys } = await agentApp()
  mounted.show({ appMode: "local" })
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})
