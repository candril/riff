import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn, moveTo } from "../testing/chat-keys"
import { send } from "../testing/composer-keys"
import { loadPrAgentThreads } from "../features/agent-threads/pr-thread"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
import { createFakeTransport } from "../providers/opencode/fake-transport"
import { loadAgentThreads, type StoredAgentThread } from "../storage/agent-threads"
import { loadComments, saveComment } from "../storage/comments"
import { clearReviewKeys, setReviewKey, type ReviewKey } from "../storage/review-key"
import type { Comment } from "../types"
import { createAgentDispatch } from "./agent-dispatch"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`
const PR = "gh:owner/repo#7"
const KEY: ReviewKey = { owner: "owner", repo: "repo", name: "feat/greet" }
const CHECKOUT = "/src/agents/repo-feat"
const SESSION: CardoSession = { sessionID: "ses_local", directory: CHECKOUT, service: "http://127.0.0.1:4096" }

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-review-key-keys-"))
  roots.push(root)
  process.env.HOME = root
  // What loadPrSession and the local startup register once they resolved the bookmark.
  setReviewKey(PR, KEY)
  setReviewKey("local", KEY)
})
afterEach(async () => {
  await app?.dispose()
  app = null
  clearReviewKeys()
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function until(arrived: () => boolean) {
  for (let i = 0; i < 200 && !arrived(); i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(arrived()).toBe(true)
}

const comment = (body: string): Comment => ({
  id: crypto.randomUUID(),
  filename: "src/greet.ts",
  line: 4,
  side: "RIGHT",
  body,
  createdAt: "2026-12-15T10:00:00.000Z",
  status: "local",
})

/** riff on the review as startup leaves it: the stored comments and agent threads loaded, each sent message recorded. */
async function open(appMode: "pr" | "local") {
  const source = appMode === "pr" ? PR : "local"
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode, source, selectedFileIndex: 0, comments: await loadComments(source) })
  mounted.agentThreads.set(await loadPrAgentThreads(source))
  const sent: StoredAgentThread[] = []
  let delivered: () => void = () => {}
  const record = (thread: StoredAgentThread) => {
    sent.push(thread)
    delivered()
  }
  const dispatch: AgentThreadDispatch = { toRiff: record, toOpencode: record }
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: dispatch,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await mounted.frame()
  const sendText = async (text: string) => {
    await mounted.setup.mockInput.typeText(text)
    const done = new Promise<void>((resolve) => (delivered = resolve))
    mounted.setup.mockInput.pressEnter()
    await done
    return mounted.frame()
  }
  /** A thread on line 3 with A, then one on the review with Ctrl-r and n, the chat's place. */
  const writeBoth = async (onLine: string, onReview: string) => {
    moveTo(mounted, keys.vimState, "export const line3 = 3")
    mounted.setup.mockInput.pressKey("A", { shift: true })
    await mounted.frame()
    await sendText(onLine)
    send(mounted, "q")
    await mounted.frame()
    mounted.setup.mockInput.pressKey("r", { ctrl: true })
    await mounted.frame()
    send(mounted, "n")
    await mounted.frame()
    await sendText(onReview)
    send(mounted, "q")
    await mounted.frame()
  }
  return { mounted, source, sent, writeBoth }
}

async function threadsOf(source: string) {
  return (await loadAgentThreads(source)).map((t) => [t.anchor ? `${t.anchor.filename}:${t.anchor.line}` : "review", t.messages.map((m) => m.body)])
}

test("PR first, then local mode on its bookmark: the comment, the agent thread on the line and the one on the review are all there", async () => {
  const pr = await open("pr")
  await saveComment(comment("rename this"), PR)
  await pr.writeBoth("why three?", "what does this change?")
  expect(pr.sent).toHaveLength(2)
  await app!.dispose()
  app = null

  const local = await open("local")
  expect(local.mounted.ctx.getState().comments.map((c) => c.body)).toEqual(["rename this"])
  expect(await threadsOf("local")).toEqual([
    ["src/greet.ts:3", ["why three?"]],
    ["review", ["what does this change?"]],
  ])
  local.mounted.setup.mockInput.pressKey("r", { ctrl: true })
  const drawn = await local.mounted.frame()
  expect(local.mounted.agentThreads.open()).toBe(true)
  expect(local.mounted.chatColumnState.open()).toBe(false)
  expect(drawn).toContain("what does this change?")
})

test("local mode first, then the PR on that bookmark: the same comment and threads, and a reply in the PR lands in the same thread", async () => {
  const local = await open("local")
  await saveComment(comment("rename this"), "local")
  await local.writeBoth("why three?", "what does this change?")
  expect(local.sent).toHaveLength(2)
  await app!.dispose()
  app = null

  const pr = await open("pr")
  expect(pr.mounted.ctx.getState().comments.map((c) => c.body)).toEqual(["rename this"])
  expect(await threadsOf(PR)).toEqual([
    ["src/greet.ts:3", ["why three?"]],
    ["review", ["what does this change?"]],
  ])
  pr.mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await pr.mounted.frame()
  send(pr.mounted, "r")
  await pr.mounted.frame()
  const reviewThread = (await loadAgentThreads(PR)).find((t) => t.anchor === null)!
  expect(pr.mounted.agentThreads.composing()).toEqual({ kind: "reply", threadId: reviewThread.id })
})

test("in local mode /opencode goes to the session opencode has in the checkout, looked up by its directory", async () => {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "local", source: "local", selectedFileIndex: 0 })
  mounted.agentThreads.set([])
  const riff = fakeAgent()
  const transport = createFakeTransport([SESSION.sessionID])
  const looked: string[] = []
  const agentDispatch = createAgentDispatch({
    demo: false,
    agent: () => riff.agent,
    agentThreads: mounted.agentThreads,
    source: () => "local",
    prUrl: () => null,
    directory: async () => CHECKOUT,
    files: () => mounted.ctx.getState().files,
    reload: () => {},
    render: () => {},
    afterPush: () => {},
    link: {
      lookup: async () => {
        throw new Error("a local review asks no one for a PR's session")
      },
      lookupDirectory: async (directory) => {
        looked.push(directory)
        return SESSION
      },
      connect: async () => transport,
      save: async () => {},
    },
  })
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: agentDispatch.dispatch,
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await agentDispatch.relink()
  expect(looked).toEqual([CHECKOUT])
  expect(mounted.agentThreads.linkedSession()).toBe(SESSION.sessionID)
  await mounted.frame()

  moveTo(mounted, keys.vimState, "export const line5 = 5")
  mounted.setup.mockInput.pressKey("A", { shift: true })
  await mounted.frame()
  expect(mounted.agentThreads.composing()).toMatchObject({ kind: "new", anchor: { filename: "src/greet.ts", line: 5 } })
  await mounted.setup.mockInput.typeText("/oc add a test for line five")
  mounted.setup.mockInput.pressEnter()
  await until(() => transport.sent.length === 1)
  const [thread] = await loadAgentThreads("local")
  expect(transport.sent[0]!.threadId).toBe(thread!.id)
  expect(transport.sent[0]!.prompt).toStartWith(`riff thread ${thread!.id} · owner/repo@feat/greet · src/greet.ts:5`)
  expect(transport.sent[0]!.prompt).toEndWith("\nyou: add a test for line five")
  expect(riff.asked).toHaveLength(0)
  agentDispatch.close()
})

test("local changes riff could not key have no agent threads: A does nothing and Ctrl-r opens the chat column", async () => {
  clearReviewKeys()
  const local = await open("local")
  local.mounted.setup.mockInput.pressKey("A", { shift: true })
  await local.mounted.frame()
  expect(local.mounted.agentThreads.open()).toBe(false)
  local.mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await local.mounted.frame()
  expect(local.mounted.chatColumnState.open()).toBe(true)
})
