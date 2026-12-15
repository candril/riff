import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { threadFiles, type StoredAgentThread } from "../../storage/agent-threads"
import type { ReactionContent } from "../../types"
import { toggleAgentReaction, type AgentThreadDispatch } from "./compose"
import { agentReactionTarget, toggleAgentReactionOn } from "./react"
import { createAgentThreadsState } from "./state"

const SOURCE = "gh:owner/repo#7"
const roots: string[] = []
let files: ReturnType<typeof threadFiles>
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "riff-agent-react-"))
  roots.push(root)
  files = threadFiles(root)
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

/** A thread asked by you, answered by riff, then by opencode, loaded into the panel's state. */
async function setup(linked: string | null = "ses_1") {
  await files.createThread(SOURCE, { id: "t1", anchor: null, message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "fix it" } })
  await files.appendMessage(SOURCE, "t1", { author: "riff", at: "2026-12-14T10:00:01.000Z", body: "It is the guard." })
  await files.appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:02.000Z", body: "Fixed. Want me to push?" })
  const agentThreads = createAgentThreadsState(() => files.loadAgentThreads(SOURCE))
  agentThreads.setLinkedSession(linked)
  await agentThreads.load()
  const reacted: Array<{ thread: StoredAgentThread; index: number; content: ReactionContent }> = []
  const dispatch: AgentThreadDispatch = {
    toRiff: () => {
      throw new Error("a reaction reached riff's agent")
    },
    toOpencode: () => {
      throw new Error("a reaction went as a reply")
    },
    reactToOpencode: (thread, index, content) => void reacted.push({ thread, index, content }),
  }
  const deps = { source: SOURCE, agentThreads, dispatch, writer: files }
  const toggle = (index: number, content: ReactionContent) => toggleAgentReaction(deps, agentThreads.threads()[0]!, index, content)
  return { agentThreads, reacted, toggle, deps }
}

test("a reaction on opencode's message is stored and sent to the session for the thread, with the message and the reaction", async () => {
  const { agentThreads, reacted, toggle } = await setup()
  await toggle(2, "+1")
  expect(agentThreads.threads()[0]!.messages[2]!.reactions).toEqual(["+1"])
  expect((await files.loadAgentThread(SOURCE, "t1"))!.messages[2]!.reactions).toEqual(["+1"])
  expect(reacted.map(({ thread, index, content }) => ({ id: thread.id, index, content }))).toEqual([{ id: "t1", index: 2, content: "+1" }])
  // Handed on as stored, the reaction in it.
  expect(reacted[0]!.thread.messages[2]!.reactions).toEqual(["+1"])
})

test("each reaction is sent as it is: 👎 and any other emoji too", async () => {
  const { reacted, toggle } = await setup()
  await toggle(2, "-1")
  await toggle(2, "rocket")
  expect(reacted.map((r) => r.content)).toEqual(["-1", "rocket"])
})

test("taking a reaction off sends nothing", async () => {
  const { agentThreads, reacted, toggle } = await setup()
  await toggle(2, "eyes")
  await toggle(2, "eyes")
  expect(reacted).toHaveLength(1)
  expect(agentThreads.threads()[0]!.messages[2]!.reactions).toBeUndefined()
  expect((await files.loadAgentThread(SOURCE, "t1"))!.messages[2]!.reactions).toBeUndefined()
})

test("a reaction on riff's message or the reviewer's own is only shown", async () => {
  const { agentThreads, reacted, toggle } = await setup()
  await toggle(0, "heart")
  await toggle(1, "+1")
  expect(reacted).toEqual([])
  expect(agentThreads.threads()[0]!.messages.map((m) => m.reactions)).toEqual([["heart"], ["+1"], undefined])
})

test("without a linked session a reaction on opencode's message is only shown", async () => {
  const { agentThreads, reacted, toggle } = await setup(null)
  await toggle(2, "+1")
  expect(reacted).toEqual([])
  expect(agentThreads.threads()[0]!.messages[2]!.reactions).toEqual(["+1"])
})

test("React… acts on the highlighted message, with its reactions, and on no pending row", async () => {
  const { agentThreads, deps } = await setup()
  agentThreads.highlight(2)
  const target = agentReactionTarget(agentThreads)
  expect(target).toEqual({ kind: "agent-message", threadId: "t1", index: 2, author: "opencode", reactions: [] })
  await toggleAgentReactionOn(deps, target as Extract<typeof target, { kind: "agent-message" }>, "+1")
  expect(agentReactionTarget(agentThreads)).toMatchObject({ index: 2, reactions: [{ content: "+1", count: 1, viewerHasReacted: true }] })
  agentThreads.upsert({ ...agentThreads.threads()[0]!, state: "failed", summary: "rate limited" })
  agentThreads.highlight(3)
  expect(agentReactionTarget(agentThreads)).toBeNull()
})
