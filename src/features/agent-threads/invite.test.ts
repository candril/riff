import { expect, test } from "bun:test"
import { createFakeTransport } from "../../providers/opencode/fake-transport"
import type { StoredAgentThread, ThreadPatch } from "../../storage/agent-threads"
import { createOpencodeInviter, invitePlace, opencodePrompt } from "./invite"
import type { ThreadStore } from "./riff-answer"
import type { AgentMessage } from "./types"

const SOURCE = "gh:owner/repo#1"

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
    msg("you", "/opencode switch the farewell too", 2),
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

test("a first invite sends one header line, then the whole thread as who said what, the command left out", () => {
  expect(opencodePrompt(thread(), SOURCE)).toBe(
    [
      "riff thread 3f9c2a1e · owner/repo#1 · src/greet.ts:2",
      "",
      "you: why a template literal?",
      "riff: It reads better than concatenation.",
      "you: switch the farewell too",
    ].join("\n")
  )
})

test("a follow-up invite sends only what came after opencode's last reply, which its session already holds", () => {
  const followUp = thread({
    messages: [
      ...thread().messages,
      msg("opencode", "Switched both. Want me to push?", 5),
      msg("riff", "The farewell test still expects the old text.", 6),
      msg("you", "/oc fix that test.", 7),
    ],
  })
  expect(opencodePrompt(followUp, SOURCE)).toBe(
    [
      "riff thread 3f9c2a1e · owner/repo#1 · src/greet.ts:2",
      "",
      "riff: The farewell test still expects the old text.",
      "you: fix that test.",
    ].join("\n")
  )
})

test("the anchor reads path:start-end for a range, and says the base's side", () => {
  expect(invitePlace({ filename: "src/farewell.ts", line: 3, startLine: 1, side: "RIGHT" })).toBe("src/farewell.ts:1-3")
  expect(invitePlace({ filename: "src/farewell.ts", line: 3, side: "LEFT" })).toBe("src/farewell.ts:3 (old)")
  expect(invitePlace(null)).toBe("whole PR")
})

test("an invite marks the thread queued, then sends its prompt to the lead", async () => {
  const transport = createFakeTransport()
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({ transport: () => transport, source: SOURCE, store })
  expect(await inviter.invite(thread())).toBe(true)
  expect(log[0]).toEqual({ threadId: "3f9c2a1e", patch: { state: "queued", summary: null } })
  expect(transport.sent).toHaveLength(1)
  expect(transport.sent[0]!.threadId).toBe("3f9c2a1e")
  expect(transport.sent[0]!.prompt).toBe(opencodePrompt(thread(), SOURCE))
})

test("a refused send fails the thread with the reason", async () => {
  const transport = createFakeTransport()
  transport.failSend = new Error("opencode POST /api/session/x/prompt: 404")
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({ transport: () => transport, source: SOURCE, store })
  await inviter.invite(thread())
  expect(log.map((e) => e.patch?.state ?? e.message?.author)).toEqual(["queued", "failed"])
  expect(log[1]!.patch!.summary).toContain("404")
})

test("no transport, no invite", async () => {
  const { store, log } = memoryStore()
  const inviter = createOpencodeInviter({ transport: () => null, source: SOURCE, store })
  expect(await inviter.invite(thread())).toBe(false)
  expect(log).toEqual([])
})
