import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { appendMessage, createThread, loadAgentThreads, patchThread, type StoredAgentThread } from "../storage/agent-threads"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import type { AgentMessage, AgentThreadState } from "../features/agent-threads/types"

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
  const root = await mkdtemp(join(tmpdir(), "riff-agent-retry-keys-"))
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

const said = (author: AgentMessage["author"], minute: number, body: string): AgentMessage => ({
  author,
  at: `2026-12-14T11:${String(minute).padStart(2, "0")}:00.000Z`,
  body,
})

/** Two /oc prompts, opencode's failed attempt at the second, then a question riff's agent answered. */
const CONVERSATION = [
  said("you", 0, "/oc fix line three"),
  said("opencode", 1, "Fixed."),
  said("you", 2, "now line four too /oc"),
  said("opencode", 3, "Could not find it."),
  said("you", 4, "why not?"),
  said("riff", 5, "It is there."),
]

interface PanelOptions {
  state?: AgentThreadState
  messages?: AgentMessage[]
  linked?: boolean
  /** The dispatch's stopOpencode, as app.ts's answers with a transport linked; left out, as with none. */
  stop?: (thread: { id: string }) => Promise<boolean>
}

/** The agent panel open and focused on one stored thread, through the app's real keymap, every hand-off to opencode recorded. */
async function agentPanel({ state = "failed", messages = CONVERSATION, linked = true, stop }: PanelOptions = {}) {
  const [first, ...rest] = messages
  await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 3, side: "RIGHT" }, message: first! })
  for (const message of rest) await appendMessage(SOURCE, "t1", message)
  await patchThread(SOURCE, "t1", { state, summary: state === "failed" ? "interrupted" : null })
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set(await loadAgentThreads(SOURCE))
  if (linked) mounted.agentThreads.setLinkedSession("ses_1")
  const sent: StoredAgentThread[] = []
  const stopped: string[] = []
  const dispatch: AgentThreadDispatch = {
    toRiff() {},
    toOpencode: (thread) => void sent.push(thread),
    ...(stop ? { stopOpencode: (thread) => (stopped.push(thread.id), stop(thread)) } : {}),
  }
  const render = () => {
    if (!mounted.setup.renderer.isDestroyed) mounted.render()
  }
  const keys = keysOn(mounted, { getCommentScope: mounted.ctx.split.commentScope, agentDispatch: dispatch, render })
  await mounted.frame()
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  const press = (key: string) => mounted.setup.mockInput.pressKey(key, { shift: true })
  /** Frames until `done` holds, the key's work being a promise the key does not wait for. */
  const settle = async (done: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 50 && !(await done()); i++) await Bun.sleep(5)
    return mounted.frame()
  }
  return { mounted, press, settle, sent, stopped, thread: () => mounted.agentThreads.threads()[0]! }
}

test("R sends the thread's last /oc prompt again, as if what came after it was never said, and shows it queued", async () => {
  const { press, settle, sent, thread } = await agentPanel()
  press("R")
  await settle(() => sent.length > 0)
  expect(sent).toHaveLength(1)
  expect(sent[0]!.messages.map((m) => m.body)).toEqual(CONVERSATION.slice(0, 3).map((m) => m.body))
  expect(thread().state).toBe("queued")
  // Nothing is taken out of the thread itself.
  expect(thread().messages).toHaveLength(CONVERSATION.length)
})

test("R while opencode still has the thread sends nothing and says S stops it", async () => {
  const { mounted, press, settle, sent } = await agentPanel({ state: "working" })
  press("R")
  await settle(() => mounted.toast.current() !== null)
  expect(sent).toEqual([])
  expect(mounted.toast.current()?.message).toContain("S stops it")
})

test("R with no /oc prompt in the thread, or no session linked, sends nothing and says why", async () => {
  const none = await agentPanel({ messages: [said("you", 0, "why two?"), said("riff", 1, "Because.")] })
  none.press("R")
  await none.settle(() => none.mounted.toast.current() !== null)
  expect(none.sent).toEqual([])
  expect(none.mounted.toast.current()?.message).toContain("No /opencode prompt")
  await app?.dispose()
  app = null
  await rm(join(process.env.HOME!, ".riff"), { recursive: true, force: true })

  const unlinked = await agentPanel({ linked: false })
  unlinked.press("R")
  await unlinked.settle(() => unlinked.mounted.toast.current() !== null)
  expect(unlinked.sent).toEqual([])
  expect(unlinked.mounted.toast.current()?.message).toContain("No opencode session linked")
})

test("S on a working thread hands the stop to the linked session, which marks it", async () => {
  const { press, settle, stopped } = await agentPanel({ state: "working", stop: async () => true })
  press("S")
  await settle(() => stopped.length > 0)
  expect(stopped).toEqual(["t1"])
})

test("S with no session to interrupt marks the thread ✗ stopped itself, stored and drawn", async () => {
  const { press, settle, thread } = await agentPanel({ state: "queued" })
  press("S")
  const drawn = await settle(async () => (await loadAgentThreads(SOURCE))[0]!.state === "failed")
  expect((await loadAgentThreads(SOURCE))[0]).toMatchObject({ state: "failed", summary: "stopped" })
  expect(thread()).toMatchObject({ state: "failed", summary: "stopped" })
  expect(drawn).toContain("✗ stopped")
  expect(drawn).not.toContain("✗ failed")
})

test("S on a thread opencode does not have stops nothing and says so", async () => {
  const { mounted, press, settle, stopped, thread } = await agentPanel({ state: "done", stop: async () => true })
  press("S")
  await settle(() => mounted.toast.current() !== null)
  expect(stopped).toEqual([])
  expect(thread().state).toBe("done")
  expect(mounted.toast.current()?.message).toContain("not working on this thread")
})

test("r without shift still replies, sending nothing", async () => {
  const { mounted, sent } = await agentPanel({ state: "idle", messages: [said("you", 0, "why two?")] })
  mounted.setup.mockInput.pressKey("r")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: "t1" })
  expect(sent).toEqual([])
})
