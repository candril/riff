import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn, moveTo } from "../testing/chat-keys"
import { composerTextareaIn } from "../testing/composer"
import { send } from "../testing/composer-keys"
import { createThread, loadAgentThreads, patchThread, type StoredAgentThread } from "../storage/agent-threads"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { prInfo } from "../testing/pr-info"
import { hashLine } from "../utils/line-hash"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`
const SOURCE = "gh:owner/repo#7"

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-keys-"))
  roots.push(root)
  process.env.HOME = root
})
afterEach(async () => {
  await app?.dispose()
  app = null
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

/** A PR with the agent panel open and focused, every sent message recorded with who it went to. */
async function agentPanel(options: { linked?: string; threads?: StoredAgentThread[]; pr?: boolean; choosable?: boolean } = {}) {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0, ...(options.pr ? { prInfo: prInfo("Greets.", { number: 7 }) } : {}) })
  mounted.agentThreads.set(options.threads ?? [])
  if (options.linked) mounted.agentThreads.setLinkedSession(options.linked)
  const sent: Array<{ to: "riff" | "opencode" | "start"; thread: StoredAgentThread }> = []
  let delivered: () => void = () => {}
  const next = () => new Promise<void>((resolve) => (delivered = resolve))
  const record = (to: "riff" | "opencode" | "start") => (thread: StoredAgentThread) => {
    sent.push({ to, thread })
    delivered()
  }
  const dispatch: AgentThreadDispatch = {
    toRiff: record("riff"),
    toOpencode: record("opencode"),
    ...(options.choosable ? { chooseOpencode: record("start") } : {}),
  }
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: dispatch,
    fileContent: mounted.fileContent,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await mounted.frame()
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  const textarea = () => composerTextareaIn(mounted.agentThreadPanel.host)
  return { mounted, keys, sent, next, textarea, press: mounted.setup.mockInput.pressKey.bind(mounted.setup.mockInput) }
}

/** Types `text` into the agent composer and sends it, resolving once it was handed on. */
async function sendText(panel: Awaited<ReturnType<typeof agentPanel>>, text: string) {
  await panel.mounted.setup.mockInput.typeText(text)
  const delivered = panel.next()
  panel.mounted.setup.mockInput.pressEnter()
  await delivered
  await panel.mounted.frame()
}

const you = (body: string, at = "2026-12-14T09:00:00.000Z") => ({ author: "you" as const, at, body })

test("A in the diff starts an agent thread on the cursor's line, anchored as a comment is, opening the panel for it", async () => {
  const panel = await agentPanel()
  const { mounted, keys } = panel
  panel.press("q")
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
  mounted.fileContent.set("src/greet.ts", Array.from({ length: 10 }, (_, i) => `export const line${i + 1} = ${i + 1}`).join("\n") + "\n", null)
  moveTo(mounted, keys.vimState, "export const line3 = 3")
  panel.press("A", { shift: true })
  const drawn = await mounted.frame()

  expect(mounted.agentThreads.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  expect(mounted.ctx.getState().inlineCommentOverlay.open).toBe(false)
  expect(mounted.agentThreads.composing()).toMatchObject({ kind: "new", anchor: { filename: "src/greet.ts", line: 3, side: "RIGHT" } })
  expect(drawn).toContain("New agent thread @ greet.ts:3")

  await sendText(panel, "why three?")
  expect(panel.sent.map((s) => s.to)).toEqual(["riff"])
  const [stored] = await loadAgentThreads(SOURCE)
  expect(stored!.anchor).toMatchObject({ filename: "src/greet.ts", line: 3, side: "RIGHT" })
  expect(stored!.anchor!.startLine).toBeUndefined()
  expect(stored!.anchor!.anchorHash).toBe(mounted.ctx.getLineMapping().hashAt(keys.vimState().line))
  // The lines around it, which let it follow a change to its own line.
  expect(stored!.anchor!.anchorContext).toEqual({
    above: ["export const line1 = 1", "export const line2 = 2"].map(hashLine),
    below: ["export const line4 = 4", "export const line5 = 5", "export const line6 = 6"].map(hashLine),
  })
  expect(stored!.messages.map((m) => m.body)).toEqual(["why three?"])
  expect(mounted.agentThreads.composing()).toBeNull()
  // In the panel at once: the watcher skips riff's own writes.
  expect(await mounted.frame()).toContain("why three?")
  // The human panel's comments never saw it.
  expect(mounted.ctx.getState().comments).toEqual([])
})

test("a thread started with A opens alone: every other thread folds, the one unfolded by hand among them", async () => {
  const first = await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" }, message: you("first?") })
  const second = await createThread(SOURCE, { id: "t2", anchor: { filename: "src/greet.ts", line: 5, side: "RIGHT" }, message: you("second?", "2026-12-14T09:01:00.000Z") })
  const panel = await agentPanel({ threads: [first, second] })
  const { mounted, keys } = panel
  // Opened on t2, the latest; t1 unfolded by hand.
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["t1"]))
  mounted.agentThreads.highlight(0)
  panel.press("z")
  panel.press("a")
  expect(mounted.agentThreads.toggledThreads().size).toBe(0)

  panel.press("h", { ctrl: true })
  moveTo(mounted, keys.vimState, "export const line8 = 8")
  panel.press("A", { shift: true })
  await mounted.frame()
  await sendText(panel, "why eight?")
  const created = panel.sent[0]!.thread.id
  expect(mounted.agentThreads.toggledThreads()).toEqual(new Set(["t1", "t2"]))
  const drawn = await mounted.frame()
  expect(drawn).toContain("why eight?")
  expect(drawn).toMatch(/:2 +first\? *\n/)
  expect(drawn).toMatch(/:5 +second\? *\n/)
  expect(mounted.agentThreads.threads().map((t) => t.id)).toContain(created)
})

test("A on a visual selection starts the thread on the range, its last line the anchor and its first the start", async () => {
  const panel = await agentPanel()
  const { mounted, keys } = panel
  panel.press("h", { ctrl: true })
  moveTo(mounted, keys.vimState, "export const line2 = 2")
  panel.press("V", { shift: true })
  panel.press("j")
  panel.press("j")
  panel.press("A", { shift: true })
  const drawn = await mounted.frame()
  expect(drawn).toContain("New agent thread @ greet.ts:2-4")

  await sendText(panel, "these three")
  const [stored] = await loadAgentThreads(SOURCE)
  expect(stored!.anchor).toMatchObject({ filename: "src/greet.ts", line: 4, startLine: 2, side: "RIGHT" })
  expect(panel.sent[0]!.thread.anchor).toEqual(stored!.anchor)
})

test("n in the panel starts a thread on the PR as a whole, which is stored without an anchor", async () => {
  const panel = await agentPanel()
  panel.press("n")
  const drawn = await panel.mounted.frame()
  expect(drawn).toContain("New agent thread on the PR")
  await sendText(panel, "summarise the PR")
  const [stored] = await loadAgentThreads(SOURCE)
  expect(stored!.anchor).toBeNull()
  expect(stored!.messages.map((m) => m.body)).toEqual(["summarise the PR"])
  expect(panel.sent[0]!.thread.anchor).toBeNull()
})

test("r replies to the highlighted thread: the message is appended, then the whole thread goes to riff's agent", async () => {
  const first = await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" }, message: you("first?") })
  const second = await createThread(SOURCE, { id: "t2", anchor: { filename: "src/greet.ts", line: 5, side: "RIGHT" }, message: you("second?", "2026-12-14T09:01:00.000Z") })
  const panel = await agentPanel({ threads: [first, second] })
  panel.press("j")
  panel.press("r")
  const drawn = await panel.mounted.frame()
  expect(panel.mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: "t2" })
  expect(drawn).toContain("Replying")
  // j and r are the composer's text now, not the panel's keys.
  await sendText(panel, "jr and more")

  expect(panel.sent.map((s) => [s.to, s.thread.id])).toEqual([["riff", "t2"]])
  expect(panel.sent[0]!.thread.messages.map((m) => m.body)).toEqual(["second?", "jr and more"])
  const stored = await loadAgentThreads(SOURCE)
  expect(stored.find((t) => t.id === "t2")!.messages.map((m) => m.body)).toEqual(["second?", "jr and more"])
  expect(stored.find((t) => t.id === "t1")!.messages.map((m) => m.body)).toEqual(["first?"])
})

test("x resolves the highlighted thread here alone, folding it onto the shelf as the human panel does", async () => {
  const thread = await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" }, message: you("why?") })
  const panel = await agentPanel({ threads: [thread] })
  // Folded by hand first: resolving drops the reader's flip, so the thread takes the resolved default.
  panel.press("z")
  panel.press("a")
  expect(panel.mounted.agentThreads.toggledThreads().has("t1")).toBe(true)
  panel.press("x")
  for (let i = 0; i < 50 && !panel.mounted.agentThreads.threads()[0]!.resolved; i++) await Bun.sleep(5)
  expect(panel.mounted.agentThreads.threads()[0]!.resolved).toBe(true)
  expect((await loadAgentThreads(SOURCE))[0]!.resolved).toBe(true)
  expect(panel.sent).toEqual([])
  const drawn = await panel.mounted.frame()
  expect(drawn).toContain("1 resolved")
  expect(drawn).not.toContain("why?")
  expect(panel.mounted.agentThreads.toggledThreads().size).toBe(0)
})

test("Enter opens the shelf of resolved threads, and x on a resolved thread opens it again", async () => {
  const open = await createThread(SOURCE, { id: "open", anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" }, message: you("still open?") })
  const done = await createThread(SOURCE, {
    id: "done",
    anchor: { filename: "src/greet.ts", line: 5, side: "RIGHT" },
    message: you("settled?", "2026-12-14T09:01:00.000Z"),
  })
  await patchThread(SOURCE, "done", { resolved: true })
  const panel = await agentPanel({ threads: [open, { ...done, resolved: true }] })
  const { mounted } = panel
  let drawn = await mounted.frame()
  expect(drawn).toContain("1 resolved")
  expect(drawn).not.toContain("settled?")

  panel.press("j")
  drawn = await mounted.frame()
  expect(drawn).toContain("za open")
  mounted.setup.mockInput.pressEnter()
  drawn = await mounted.frame()
  expect(mounted.agentThreads.openShelves().has("src/greet.ts")).toBe(true)
  expect(drawn).toContain("settled?")

  panel.press("j")
  drawn = await mounted.frame()
  expect(drawn).toContain("x reopen")
  panel.press("x")
  for (let i = 0; i < 50 && mounted.agentThreads.threads().find((t) => t.id === "done")!.resolved; i++) await Bun.sleep(5)
  expect(mounted.agentThreads.threads().find((t) => t.id === "done")!.resolved).toBe(false)
  expect((await loadAgentThreads(SOURCE)).find((t) => t.id === "done")!.resolved).toBe(false)
  drawn = await mounted.frame()
  expect(drawn).not.toContain("1 resolved")
  expect(drawn).toContain("settled?")
})

test("Esc drops the message: nothing stored, nothing sent, and the panel's keys are back", async () => {
  const panel = await agentPanel()
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("never mind")
  send(panel.mounted, "\x1b")
  await panel.mounted.frame()
  expect(panel.mounted.agentThreads.composing()).toBeNull()
  expect(await loadAgentThreads(SOURCE)).toEqual([])
  expect(panel.sent).toEqual([])
  panel.press("q")
  expect(panel.mounted.agentThreads.open()).toBe(false)
})

test("a leading / offers /opencode and /oc once a session is linked; the one chosen routes the message there", async () => {
  const panel = await agentPanel({ linked: "ses_1" })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("/")
  const offered = await panel.mounted.frame()
  expect(panel.mounted.agentThreads.slash()).not.toBeNull()
  expect(offered).toContain("/command")
  expect(offered).toContain("/opencode")
  expect(offered).toContain("/oc ")
  await panel.mounted.setup.mockInput.typeText("op")
  panel.mounted.setup.mockInput.pressTab()
  expect(panel.textarea().plainText).toBe("/opencode ")
  await sendText(panel, "fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["opencode"])
  expect(panel.sent[0]!.thread.messages[0]!.body).toBe("/opencode fix it")
})

test("/oc is the alias: typed out, the message goes to the session", async () => {
  const panel = await agentPanel({ linked: "ses_1" })
  panel.press("n")
  await sendText(panel, "/oc fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["opencode"])
})

test("without a linked session / offers /opencode to choose a session, and the message goes to the choice", async () => {
  const panel = await agentPanel({ choosable: true })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("/")
  const drawn = await panel.mounted.frame()
  expect(panel.mounted.agentThreads.slash()).not.toBeNull()
  expect(drawn).toContain("/command")
  expect(drawn).toContain("choose session")
  await sendText(panel, "opencode fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["start"])
  expect(panel.sent[0]!.thread.messages[0]!.body).toBe("/opencode fix it")
})

test("with no session and nothing to start one, /opencode goes to riff's agent as typed", async () => {
  const panel = await agentPanel()
  panel.press("n")
  await sendText(panel, "/opencode fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["riff"])
  expect(panel.sent[0]!.thread.messages[0]!.body).toBe("/opencode fix it")
})

test("/opencode further into a message is text: no picker, and riff's agent answers", async () => {
  const panel = await agentPanel({ linked: "ses_1" })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("ask /op")
  expect(panel.mounted.agentThreads.slash()).toBeNull()
  await sendText(panel, "encode later")
  expect(panel.sent.map((s) => s.to)).toEqual(["riff"])
})

test("@ opens no picker in the agent composer, and a path stays plain text", async () => {
  const panel = await agentPanel({ linked: "ses_1", pr: true })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("@")
  const drawn = await panel.mounted.frame()
  expect(panel.mounted.agentThreads.slash()).toBeNull()
  for (const token of ["@attach", "@opencode", "@src/greet.ts"]) expect(drawn).not.toContain(token)
  await sendText(panel, "src/greet.ts why?")
  expect(panel.sent.map((s) => s.to)).toEqual(["riff"])
  expect(panel.sent[0]!.thread.messages[0]).toEqual({ author: "you", at: expect.any(String), body: "@src/greet.ts why?", file: expect.any(String) })
})
