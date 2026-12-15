import { afterEach, expect, test } from "bun:test"
import { mountApp } from "../testing/app-render"
import { escape, keysOn, moveTo } from "../testing/chat-keys"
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
  agentThread("a1", {
    anchor: at(2),
    state: "done",
    summary: "edited 1 file",
    messages: [
      { author: "you", at: "2026-12-14T11:00:00Z", body: "first agent ask" },
      { author: "opencode", at: "2026-12-14T11:00:30Z", body: "fixed it" },
    ],
  }),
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
  mounted.show({ appMode: "pr", source: "gh:owner/repo#7", comments: [HUMAN], selectedFileIndex: 0 })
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
  // The PR's thread has the latest message: it alone opens, the others folded to a row that still says where opencode is.
  expect(drawn).toContain("opencode  ✗ failed")
  expect(drawn).toMatch(/:2 +fixed it +2 msgs +✓ done/)
  expect(drawn).toMatch(/:4 +second agent ask +1 msg +\S opencode queued/)
  expect(drawn).not.toContain("first agent ask")
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a1", "a2"]))
  expect(mounted.agentThreads.highlightedIndex()).toBe(0)
  expect(drawn.indexOf("about the whole PR")).toBeLessThan(drawn.indexOf("fixed it"))

  mounted.setup.mockInput.pressKey("q")
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})

/** What the diff's cursor is on. */
const cursorContent = (mounted: NonNullable<typeof app>) => mounted.ctx.getLineMapping().getLine(mounted.ctx.getVimState().line)?.content

test("j and k walk the agent threads' rows, opencode's pending ones among them, held at the ends, the diff's cursor along", async () => {
  const { mounted, keys } = await agentApp()
  await toggleFromPalette(mounted)
  // The panel opens on the PR's thread alone; these two unfolded, every row is drawn.
  mounted.agentThreads.toggleFold("a1")
  mounted.agentThreads.toggleFold("a2")
  mounted.agentThreads.highlight(0)
  const line = mounted.ctx.getVimState().line
  const press = (key: string) => mounted.setup.mockInput.pressKey(key)
  press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  // The PR's thread is on no line: the cursor stays.
  expect(mounted.ctx.getVimState().line).toBe(line)
  // Each thread is its question and opencode's row: failed, the answer, queued.
  for (let i = 0; i < 8; i++) press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(5)
  press("k")
  expect(mounted.agentThreads.highlightedIndex()).toBe(4)
  // As the human panel's j/k do, the diff's cursor goes to the highlighted thread's line.
  expect(cursorContent(mounted)).toBe("export const line4 = 4")
  press("k")
  press("k")
  expect(cursorContent(mounted)).toBe("export const line2 = 2")
})

test("j scrolls a highlighted answer taller than the panel down to its last line before moving on, and k back up", async () => {
  const { mounted } = await agentApp()
  const answer = Array.from({ length: 50 }, (_, i) => `answer line ${i + 1}`).join("\n\n")
  mounted.agentThreads.set([
    agentThread("tall", {
      anchor: null,
      messages: [
        { author: "you", at: "2026-12-14T11:00:00Z", body: "explain everything" },
        { author: "riff", at: "2026-12-14T11:01:00Z", body: answer },
      ],
    }),
    THREADS[0]!,
  ])
  await toggleFromPalette(mounted)
  const press = async (key: string) => {
    mounted.setup.mockInput.pressKey(key)
    return mounted.frame()
  }
  let drawn = await press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  expect(drawn).toMatch(/answer line 1$/m)
  expect(drawn).not.toContain("answer line 50")

  for (let i = 0; i < 80 && !drawn.includes("answer line 50"); i++) drawn = await press("j")
  expect(drawn).toContain("answer line 50")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)

  drawn = await press("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(2)
  // Folded: the panel opened on the tall thread, the latest.
  expect(drawn).toMatch(/:2 +fixed it +2 msgs/)

  // Back up into it from below, it shows its tail, and k walks it up to its first line.
  drawn = await press("k")
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  expect(drawn).toContain("answer line 50")
  expect(drawn).not.toMatch(/answer line 1$/m)
  for (let i = 0; i < 80 && !/answer line 1$/m.test(drawn); i++) drawn = await press("k")
  expect(drawn).toMatch(/answer line 1$/m)
  expect(mounted.agentThreads.highlightedIndex()).toBe(1)
  // Its author row and the blank above it, then the question before it.
  for (let i = 0; i < 3 && mounted.agentThreads.highlightedIndex() === 1; i++) drawn = await press("k")
  expect(mounted.agentThreads.highlightedIndex()).toBe(0)
  expect(drawn).toContain("explain everything")
})

test("Ctrl-t opens the human panel in the agent panel's place, and toggling the agent one closes the human one", async () => {
  const { mounted, keys } = await agentApp()
  await toggleFromPalette(mounted)
  mounted.setup.mockInput.pressKey("t", { ctrl: true })
  const human = await mounted.frame()
  expect(mounted.ctx.getState().inlineCommentOverlay.open).toBe(true)
  expect(human).toContain("a human question")
  expect(human).not.toContain("about the whole PR")

  const agent = await toggleFromPalette(mounted)
  expect(mounted.ctx.getState().inlineCommentOverlay.open).toBe(false)
  expect(mounted.agentThreads.open()).toBe(true)
  expect(agent).toContain("about the whole PR")
  expect(agent).not.toContain("a human question")
  // The agent threads never joined the review's comments: the human panel and sync see only the human one.
  expect(mounted.ctx.getState().comments.map((c) => c.id)).toEqual(["h1"])
})

test("outside a PR the toggle opens nothing", async () => {
  const { mounted, keys } = await agentApp()
  mounted.show({ appMode: "local", source: "test" })
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})

test("Ctrl-r opens the panel on the thread at the diff's cursor, and Ctrl-r inside it closes it, as Ctrl-t does the human panel", async () => {
  const { mounted } = await agentApp()
  moveTo(mounted, () => mounted.ctx.getVimState(), "export const line4 = 4")
  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  // The PR's thread and the one on line 2 come first, folded to a row each: only the thread asked for opens.
  expect(mounted.agentThreads.highlightedIndex()).toBe(2)
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a1", "a3"]))
  expect(mounted.agentThreads.composing()).toBeNull()

  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})

test("A folds every other thread as the composer opens, before anything is typed; Escape puts the folds back as they were", async () => {
  const { mounted } = await agentApp()
  moveTo(mounted, () => mounted.ctx.getVimState(), "export const line4 = 4")
  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a1", "a3"]))
  mounted.setup.mockInput.pressKey("h", { ctrl: true })
  await mounted.frame()
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")

  moveTo(mounted, () => mounted.ctx.getVimState(), "export const line6 = 6")
  mounted.setup.mockInput.pressKey("A", { shift: true })
  let drawn = await mounted.frame()
  expect(mounted.agentThreads.composing()).toMatchObject({ kind: "new" })
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a1", "a2", "a3"]))
  expect(drawn).toMatch(/:4 +second agent ask +1 msg +\S opencode queued/)
  expect(drawn).not.toContain("opencode  ✗ failed")

  await escape(mounted)
  drawn = await mounted.frame()
  expect(mounted.agentThreads.composing()).toBeNull()
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a1", "a3"]))
  expect(drawn).not.toMatch(/:4 +second agent ask +1 msg/)
})

test("a thread unfolded by hand stays open through redraws and a reload, and a folded one stays folded as a message arrives", async () => {
  const { mounted } = await agentApp()
  await toggleFromPalette(mounted)
  const press = (key: string) => mounted.setup.mockInput.pressKey(key)
  // On a1's folded row, the next thread's.
  press("J")
  press("z")
  press("a")
  let drawn = await mounted.frame()
  expect(drawn).toContain("first agent ask")

  // What the watcher does as opencode answers a2: every thread read afresh.
  const answered = agentThread("a2", {
    anchor: at(4),
    state: "done",
    messages: [
      { author: "you", at: "2026-12-14T11:01:00Z", body: "second agent ask" },
      { author: "opencode", at: "2026-12-14T11:03:00Z", body: "four is fine" },
    ],
  })
  mounted.agentThreads.set(THREADS.map((t) => (t.id === "a2" ? answered : { ...t, messages: [...t.messages] })))
  mounted.render()
  drawn = await mounted.frame()
  expect(drawn).toContain("first agent ask")
  expect(drawn).toContain("about the whole PR")
  expect(drawn).toMatch(/:4 +four is fine +2 msgs +✓ done/)

  // Closed and opened again, the panel opens afresh on one thread: a1, at whose line J left the diff's cursor.
  press("q")
  drawn = await toggleFromPalette(mounted)
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["a2", "a3"]))
  expect(drawn).toContain("first agent ask")
  expect(drawn).not.toContain("opencode  ✗ failed")
})

test("Ctrl-e widens the agent panel as it widens the human one, and narrows it again", async () => {
  const { mounted } = await agentApp()
  await toggleFromPalette(mounted)
  const narrow = mounted.agentThreadPanel.host.width
  mounted.setup.mockInput.pressKey("e", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreadPanel.host.width).toBeGreaterThan(narrow)
  expect(mounted.ctx.getState().inlineCommentOverlay.expanded).toBe(true)
  mounted.setup.mockInput.pressKey("e", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreadPanel.host.width).toBe(narrow)
})
