import { expect, test } from "bun:test"
import { createFakeTransport } from "../../providers/opencode/fake-transport"
import type { StoredAgentThread, ThreadPatch } from "../../storage/agent-threads"
import { TWO_FILES } from "../../testing/diffs"
import { parseDiff } from "../../utils/diff-parser"
import { createOpencodeInviter, opencodePrompt } from "./invite"
import type { ThreadStore } from "./riff-answer"
import type { AgentMessage } from "./types"

const files = parseDiff(TWO_FILES)
const SOURCE = "gh:owner/repo#1"
const PR = "https://github.com/owner/repo/pull/1"

const msg = (author: AgentMessage["author"], body: string, minute: number): AgentMessage => ({
  author,
  at: new Date(Date.UTC(2026, 11, 14, 10, minute)).toISOString(),
  body,
})

const thread = (extra: Partial<StoredAgentThread> = {}): StoredAgentThread => ({
  id: "3f9c2a1e",
  anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" },
  createdAt: "2026-12-14T10:00:00.000Z",
  resolved: false,
  state: "idle",
  summary: null,
  messages: [
    msg("you", "why a template literal?", 0),
    msg("riff", "It reads better than concatenation.", 1),
    msg("you", "@opencode switch the farewell too", 2),
  ],
  ...extra,
})

function memoryStore() {
  const log: Array<{ threadId: string; patch?: ThreadPatch; message?: AgentMessage }> = []
  const store: ThreadStore = {
    appendMessage: async (_s, threadId, message) => void log.push({ threadId, message }),
    patchThread: async (_s, threadId, patch) => void log.push({ threadId, patch }),
  }
  return { store, log }
}

test("the prompt names the thread as the skill expects, with the whole transcript and the anchored hunk", () => {
  const prompt = opencodePrompt(thread(), files, PR)
  expect(prompt.split("\n")[0]).toBe("riff thread 3f9c2a1e")
  expect(prompt).toContain('a subagent whose title contains "riff thread 3f9c2a1e"')
  expect(prompt).toContain(PR)
  expect(prompt).toContain("Anchor: src/greet.ts:2, new (the PR's head) side.")
  expect(prompt).toContain("Hunk: @@ -1,5 +1,5 @@")
  expect(prompt).toContain("+  return `Hello ${name}`")
  expect(prompt).toContain("--- reviewer, 2026-12-14 10:00\nwhy a template literal?")
  expect(prompt).toContain("--- riff's agent, 2026-12-14 10:01\nIt reads better than concatenation.")
  expect(prompt).toContain("@opencode switch the farewell too")
})

test("a range carries every line it covers, on the side it was drawn on", () => {
  const prompt = opencodePrompt(thread({ anchor: { filename: "src/farewell.ts", line: 3, startLine: 1, side: "RIGHT" } }), files, PR)
  expect(prompt).toContain("Anchor: src/farewell.ts:1-3")
  const selected = prompt.split("```diff\n")[1]!.split("\n```")[0]!.split("\n")
  expect(selected).toHaveLength(3)
  expect(selected[0]).toMatch(/1 \+export function farewell\(name: string\) \{$/)
  expect(selected[2]).toMatch(/3 \+\}$/)
})

test("a thread on the PR, or on a line the diff lost, says so", () => {
  expect(opencodePrompt(thread({ anchor: null }), files, PR)).toContain("Anchor: the whole PR")
  expect(opencodePrompt(thread({ anchor: { filename: "gone.ts", line: 4, side: "RIGHT" } }), files, null)).toContain(
    "The diff no longer shows that line"
  )
})

test("an invite marks the thread queued, then sends its prompt to the lead", async () => {
  const transport = createFakeTransport()
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({ transport: () => transport, source: SOURCE, files: () => files, prUrl: () => PR, store })
  expect(await inviter.invite(thread())).toBe(true)
  expect(log[0]).toEqual({ threadId: "3f9c2a1e", patch: { state: "queued", summary: null } })
  expect(transport.sent).toHaveLength(1)
  expect(transport.sent[0]!.threadId).toBe("3f9c2a1e")
  expect(transport.sent[0]!.prompt).toBe(opencodePrompt(thread(), files, PR))
})

test("a refused send fails the thread with the reason", async () => {
  const transport = createFakeTransport()
  transport.failSend = new Error("opencode POST /api/session/x/prompt: 404")
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({
    transport: () => transport,
    source: SOURCE,
    files: () => files,
    prUrl: () => PR,
    store,
    now: () => new Date("2026-12-14T12:00:00.000Z"),
  })
  await inviter.invite(thread())
  expect(log.map((e) => e.patch?.state ?? e.message?.author)).toEqual(["queued", "failed", "riff"])
  expect(log[2]!.message!.body).toContain("404")
})

test("no transport, no invite", async () => {
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({ transport: () => null, source: SOURCE, files: () => files, prUrl: () => PR, store })
  expect(await inviter.invite(thread())).toBe(false)
  expect(log).toEqual([])
})
