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
async function agentPanel(options: { linked?: string; threads?: StoredAgentThread[]; pr?: boolean } = {}) {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0, ...(options.pr ? { prInfo: prInfo("Greets.", { number: 7 }) } : {}) })
  mounted.agentThreads.set(options.threads ?? [])
  if (options.linked) mounted.agentThreads.setLinkedSession(options.linked)
  const sent: Array<{ to: "riff" | "opencode"; thread: StoredAgentThread }> = []
  let delivered: () => void = () => {}
  const next = () => new Promise<void>((resolve) => (delivered = resolve))
  const record = (to: "riff" | "opencode") => (thread: StoredAgentThread) => {
    sent.push({ to, thread })
    delivered()
  }
  const dispatch: AgentThreadDispatch = { toRiff: record("riff"), toOpencode: record("opencode") }
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: dispatch,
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

test("c in the diff with the agent panel open starts an agent thread on the cursor's line, anchored as a comment is", async () => {
  const panel = await agentPanel()
  const { mounted, keys } = panel
  panel.press("h", { ctrl: true })
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
  moveTo(mounted, keys.vimState, "export const line3 = 3")
  panel.press("c")
  const drawn = await mounted.frame()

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
  expect(stored!.messages.map((m) => m.body)).toEqual(["why three?"])
  expect(mounted.agentThreads.composing()).toBeNull()
  // In the panel at once: the watcher skips riff's own writes.
  expect(await mounted.frame()).toContain("why three?")
  // The human panel's comments never saw it.
  expect(mounted.ctx.getState().comments).toEqual([])
})

test("c on a visual selection starts the thread on the range, its last line the anchor and its first the start", async () => {
  const panel = await agentPanel()
  const { mounted, keys } = panel
  panel.press("h", { ctrl: true })
  moveTo(mounted, keys.vimState, "export const line2 = 2")
  panel.press("V", { shift: true })
  panel.press("j")
  panel.press("j")
  panel.press("c")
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

test("x resolves the highlighted thread here alone", async () => {
  const thread = await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" }, message: you("why?") })
  const panel = await agentPanel({ threads: [thread] })
  panel.press("x")
  for (let i = 0; i < 50 && !panel.mounted.agentThreads.threads()[0]!.resolved; i++) await Bun.sleep(5)
  expect(panel.mounted.agentThreads.threads()[0]!.resolved).toBe(true)
  expect((await loadAgentThreads(SOURCE))[0]!.resolved).toBe(true)
  expect(panel.sent).toEqual([])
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
  expect(drawn).toContain("⏎ open")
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

test("@opencode is completed and routed to the session once one is linked", async () => {
  const panel = await agentPanel({ linked: "ses_1" })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("@op")
  const offered = await panel.mounted.frame()
  expect(panel.mounted.agentThreads.mention()).not.toBeNull()
  expect(offered).toContain("opencode")
  panel.mounted.setup.mockInput.pressTab()
  expect(panel.textarea().plainText).toBe("@opencode ")
  await sendText(panel, "fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["opencode"])
  expect(panel.sent[0]!.thread.messages[0]!.body).toBe("@opencode fix it")
})

test("without a linked session @opencode is not offered, and the message goes to riff's agent", async () => {
  const panel = await agentPanel()
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("@op")
  const drawn = await panel.mounted.frame()
  expect(drawn).toContain("No match for @op")
  expect(drawn).not.toContain("@opencode")
  await sendText(panel, "encode fix it")
  expect(panel.sent.map((s) => s.to)).toEqual(["riff"])
  expect(panel.sent[0]!.thread.messages[0]!.body).toBe("@opencode fix it")
})

test("@ offers what the chat attached, @opencode first once a session is linked", async () => {
  const panel = await agentPanel({ linked: "ses_1", pr: true })
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("@")
  const drawn = await panel.mounted.frame()
  for (const token of ["@opencode", "@line", "@selection", "@file", "@pr", "@src/greet.ts"]) expect(drawn).toContain(token)
  expect(drawn.indexOf("@opencode")).toBeLessThan(drawn.indexOf("@line"))
  await panel.mounted.setup.mockInput.typeText("gree")
  panel.mounted.setup.mockInput.pressTab()
  expect(panel.textarea().plainText).toBe("@src/greet.ts ")
})

test("@line in the PR thread attaches the diff cursor's line as it was sent, stored with the message as typed", async () => {
  const panel = await agentPanel()
  const { mounted, keys } = panel
  panel.press("h", { ctrl: true })
  moveTo(mounted, keys.vimState, "export const line3 = 3")
  panel.press("r", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "new", anchor: null })

  await sendText(panel, "why is @line three? ")
  const message = panel.sent[0]!.thread.messages[0]!
  expect(message.body).toBe("why is @line three?")
  expect(message.attachments).toHaveLength(1)
  expect(message.attachments![0]).toStartWith("[@line: src/greet.ts:3 (new side)]")
  expect(message.attachments![0]).toMatch(/^>\s+3 \+export const line3 = 3$/m)
  const [stored] = await loadAgentThreads(SOURCE)
  expect(stored!.messages[0]!.attachments).toEqual(message.attachments)
})

test("@line with the cursor on no line keeps the message in the composer, unsent", async () => {
  const panel = await agentPanel()
  panel.press("n")
  await panel.mounted.setup.mockInput.typeText("why @line? ")
  panel.mounted.setup.mockInput.pressEnter()
  const drawn = await panel.mounted.frame()
  expect(drawn).toContain("@line needs the diff cursor on a line")
  expect(panel.mounted.agentThreads.composing()).toEqual({ kind: "new", anchor: null })
  expect(panel.textarea().plainText).toBe("why @line? ")
  expect(panel.sent).toEqual([])
  expect(await loadAgentThreads(SOURCE)).toEqual([])
})
