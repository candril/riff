import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "fs"
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { send } from "../testing/composer-keys"
import { agentThread } from "../testing/agent-threads"
import { loadAgentThreads, type StoredAgentThread } from "../storage/agent-threads"
import { reviewStoreDir } from "../storage/pr-store"
import { loadPrAgentThreads } from "../features/agent-threads/pr-thread"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import type { AgentThread } from "../features/agent-threads/types"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
import { createFakeTransport } from "../providers/opencode/fake-transport"
import { createAgentDispatch } from "./agent-dispatch"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`
const SOURCE = "gh:owner/repo#7"
const SESSION: CardoSession = { sessionID: "ses_lead", directory: "/repo", service: "http://127.0.0.1:4096" }

/** The real dispatch answers without being awaited, so a test waits for what it hands on. */
async function until(arrived: () => boolean) {
  for (let i = 0; i < 200 && !arrived(); i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(arrived()).toBe(true)
}

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-pr-thread-keys-"))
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

async function review(appMode: "pr" | "local", threads: readonly AgentThread[] = []) {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode, source: appMode === "pr" ? SOURCE : "local", selectedFileIndex: 0 })
  mounted.agentThreads.set(threads)
  const sent: StoredAgentThread[] = []
  let delivered: () => void = () => {}
  const record = (thread: StoredAgentThread) => {
    sent.push(thread)
    delivered()
  }
  const dispatch: AgentThreadDispatch = { toRiff: record, toOpencode: record }
  keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: dispatch,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await mounted.frame()
  const ctrlR = () => mounted.setup.mockInput.pressKey("r", { ctrl: true })
  const sendText = async (text: string) => {
    await mounted.setup.mockInput.typeText(text)
    const done = new Promise<void>((resolve) => (delivered = resolve))
    mounted.setup.mockInput.pressEnter()
    await done
    return mounted.frame()
  }
  return { mounted, sent, ctrlR, sendText }
}

test("on a PR with no thread on it yet, Ctrl-r opens the agent panel and n starts one, and the chat column stays shut", async () => {
  const { mounted, sent, ctrlR, sendText } = await review("pr")
  ctrlR()
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  expect(mounted.agentThreads.composing()).toBeNull()
  expect(mounted.chatColumnState.open()).toBe(false)

  send(mounted, "n")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "new", anchor: null })
  const drawn = await sendText("what does this PR change?")
  expect(drawn).toContain("what does this PR change?")
  const stored = await loadAgentThreads(SOURCE)
  expect(stored.map((t) => [t.anchor, t.messages.map((m) => m.body)])).toEqual([[null, ["what does this PR change?"]]])
  expect(sent.map((t) => t.id)).toEqual([stored[0]!.id])
})

test("Ctrl-r opens the panel with the PR's thread on top of the line threads, r replies in it, and Ctrl-r from the panel closes it", async () => {
  const onLine = agentThread("line", { messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "about line 3" }] })
  const onPr = agentThread("pr", { anchor: null, messages: [{ author: "you", at: "2026-12-14T11:01:00Z", body: "about the PR" }] })
  const { mounted, ctrlR } = await review("pr", [onLine, onPr])
  ctrlR()
  const drawn = await mounted.frame()
  expect(drawn).toContain("about the PR")
  expect(mounted.agentThreads.highlightedIndex()).toBe(0)
  send(mounted, "r")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: "pr" })

  send(mounted, "\x1b")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toBeNull()
  ctrlR()
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
  expect(mounted.chatColumnState.open()).toBe(false)

  ctrlR()
  await mounted.frame()
  send(mounted, "q")
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(false)
  expect(mounted.ctx.getState().focusedPanel).toBe("diff")
})

test("a resolved thread on the PR is not reopened: n starts a fresh one", async () => {
  const done = agentThread("old", { anchor: null, resolved: true })
  const { mounted, ctrlR } = await review("pr", [done])
  ctrlR()
  await mounted.frame()
  send(mounted, "n")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "new", anchor: null })
})

test("the PR's chat history shows as its thread on the PR, once, and riff's agent resumes the chat's session", async () => {
  const dir = reviewStoreDir(SOURCE)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, "chat.json"),
    JSON.stringify({
      sessionId: "chat-session",
      headSha: "abc",
      entries: [
        { kind: "question", text: "why the retry?", labels: ["src/greet.ts:3"] },
        { kind: "answer", text: "Because the API flakes.", interrupted: false },
        { kind: "question", text: "and the timeout?", labels: [] },
        { kind: "answer", text: "It waits", interrupted: true },
      ],
    }),
  )

  const first = await loadPrAgentThreads(SOURCE)
  expect(existsSync(join(dir, "chat.json"))).toBe(false)
  expect(first.map((t) => [t.anchor, t.riffSessionId, t.messages.map((m) => `${m.author}: ${m.body}`)])).toEqual([
    [null, "chat-session", ["you: why the retry?", "riff: Because the API flakes.", "you: and the timeout?", "riff: It waits\n\n_(stopped)_"]],
  ])
  expect(await loadPrAgentThreads(SOURCE)).toHaveLength(1)

  const { mounted, ctrlR } = await review("pr", first)
  ctrlR()
  const drawn = await mounted.frame()
  send(mounted, "r")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: first[0]!.id })
  expect(drawn).toContain("why the retry?")
  expect(drawn).toContain("Because the API flakes.")
  expect(drawn.split("why the retry?")).toHaveLength(2)
})

test("through the app's dispatch, the PR's thread asks riff's agent a plain message and invites the linked opencode session with /opencode", async () => {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set([])
  const riff = fakeAgent()
  const transport = createFakeTransport([SESSION.sessionID])
  const agentDispatch = createAgentDispatch({
    demo: false,
    agent: () => riff.agent,
    agentThreads: mounted.agentThreads,
    source: () => SOURCE,
    prUrl: () => "https://github.com/owner/repo/pull/7",
    files: () => mounted.ctx.getState().files,
    reload: () => {},
    render: () => {},
    afterPush: () => {},
    link: { lookup: async () => SESSION, connect: async () => transport, save: async () => {} },
  })
  keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: agentDispatch.dispatch,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await agentDispatch.relink()
  expect(mounted.agentThreads.linkedSession()).toBe(SESSION.sessionID)
  await mounted.frame()

  const sendText = async (text: string, arrived: () => boolean) => {
    await mounted.setup.mockInput.typeText(text)
    mounted.setup.mockInput.pressEnter()
    await until(arrived)
    return mounted.frame()
  }

  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  mounted.setup.mockInput.pressKey("n")
  await mounted.frame()
  await sendText("why the retry?", () => riff.asked.length === 1)
  expect(riff.asked[0]).toContain("why the retry?")
  expect(transport.sent).toHaveLength(0)
  const [thread] = await loadAgentThreads(SOURCE)
  expect(thread!.anchor).toBeNull()

  mounted.setup.mockInput.pressKey("r")
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: thread!.id })
  await sendText("/opencode add a test for it", () => transport.sent.length === 1)
  expect(transport.sent[0]!.threadId).toBe(thread!.id)
  expect(transport.sent[0]!.prompt).toEndWith("\nyou: add a test for it")
  expect(riff.asked).toHaveLength(1)
  agentDispatch.close()
})

test("riff's answer is drawn under its thread as it streams, and the stored message takes its place with nothing between", async () => {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set([])
  const riff = fakeAgent()
  const reloads: Array<readonly string[]> = []
  const agentDispatch = createAgentDispatch({
    demo: true,
    agent: () => riff.agent,
    agentThreads: mounted.agentThreads,
    source: () => SOURCE,
    prUrl: () => null,
    files: () => mounted.ctx.getState().files,
    reload: async () => {
      mounted.agentThreads.set(await loadAgentThreads(SOURCE))
      // What the panel would draw right after the reload: the answer once, stored or streaming, never both nor neither.
      reloads.push(mounted.agentThreads.threads().flatMap((t) => t.messages.map((m) => m.body)))
    },
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
    afterPush: () => {},
  })
  keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: agentDispatch.dispatch,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await mounted.frame()
  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  mounted.setup.mockInput.pressKey("n")
  await mounted.frame()
  await mounted.setup.mockInput.typeText("why the retry?")
  mounted.setup.mockInput.pressEnter()
  await until(() => riff.asked.length === 1)
  const [thread] = mounted.agentThreads.threads()

  let drawn = await mounted.frame()
  expect(mounted.agentThreads.streaming().get(thread!.id)).toBe("")
  const lines = drawn.split("\n")
  const asked = lines.findIndex((line) => line.includes("why the retry?"))
  const answering = lines.findIndex((line, i) => i > asked && line.includes("riff "))
  expect(answering).toBeGreaterThan(asked)
  expect(lines[answering]).toMatch(/riff {2}\S thinking/)

  riff.events().text("Because the API ")
  drawn = await mounted.frame()
  expect(drawn).toContain("why the retry?")
  expect(drawn).toContain("Because the API")

  riff.answer("flakes.")
  await until(() => mounted.agentThreads.streaming().size === 0)
  expect(reloads.at(-1)).toEqual(["why the retry?", "Because the API flakes."])
  drawn = await mounted.frame()
  expect(drawn.split("Because the API flakes.")).toHaveLength(2)
  const stored = await loadAgentThreads(SOURCE)
  expect(stored[0]!.messages.map((m) => [m.author, m.body])).toEqual([
    ["you", "why the retry?"],
    ["riff", "Because the API flakes."],
  ])
  agentDispatch.close()
})

test("in a local review riff could not key Ctrl-r still opens the chat column: there are no agent threads there", async () => {
  const { mounted, ctrlR } = await review("local")
  ctrlR()
  await mounted.frame()
  expect(mounted.chatColumnState.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("chat")
  expect(mounted.agentThreads.open()).toBe(false)
})
