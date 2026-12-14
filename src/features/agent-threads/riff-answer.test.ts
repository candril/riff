import { expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import type { Agent } from "../../providers/agent/agent"
import { threadFiles, type StoredAgentThread, type ThreadPatch } from "../../storage/agent-threads"
import { TWO_FILES } from "../../testing/diffs"
import { parseDiff } from "../../utils/diff-parser"
import { fakeAgent } from "../chat/fake-agent"
import { createThreadAnswerer, INTERRUPTED_MARK, type ThreadStore } from "./riff-answer"
import type { AgentMessage } from "./types"

const files = parseDiff(TWO_FILES)
const SOURCE = "gh:owner/repo#1"

/** An agent whose every session is a fake of its own, so two threads can be answered apart. */
function agents() {
  const sessions: Array<ReturnType<typeof fakeAgent>> = []
  const agent: Agent = {
    model: "claude-opus-5-5",
    start(events, resumeId) {
      const fake = fakeAgent()
      sessions.push(fake)
      return fake.agent.start(events, resumeId)
    },
  }
  return { agent, sessions }
}

function memoryStore() {
  const appended: Array<{ threadId: string; message: AgentMessage }> = []
  const patches: Array<{ threadId: string; patch: ThreadPatch }> = []
  const store: ThreadStore = {
    appendMessage: async (_source, threadId, message) => void appended.push({ threadId, message }),
    patchThread: async (_source, threadId, patch) => void patches.push({ threadId, patch }),
  }
  return { store, appended, patches }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

let minute = 0
const msg = (author: AgentMessage["author"], body: string): AgentMessage => ({
  author,
  at: new Date(Date.UTC(2026, 11, 14, 10, minute++)).toISOString(),
  body,
})

const thread = (id: string, messages: AgentMessage[], extra: Partial<StoredAgentThread> = {}): StoredAgentThread => ({
  id,
  anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" },
  createdAt: messages[0]?.at ?? "2026-12-14T10:00:00.000Z",
  resolved: false,
  state: "idle",
  summary: null,
  messages,
  ...extra,
})

function setup() {
  const { agent, sessions } = agents()
  const memory = memoryStore()
  const saved: string[] = []
  const answerer = createThreadAnswerer({
    agent,
    source: SOURCE,
    files: () => files,
    store: memory.store,
    now: () => new Date("2026-12-14T12:00:00.000Z"),
    saved: (id) => void saved.push(id),
  })
  return { answerer, sessions, saved, ...memory }
}

test("riff's agent reads opencode's result and summary, with the anchor's hunk, and its answer is written", async () => {
  const { answerer, sessions, appended } = setup()
  const t = thread(
    "t1",
    [msg("you", "/opencode use a template"), msg("opencode", "Switched to a template literal."), msg("you", "is it escaped?")],
    { summary: "edited 1 file" },
  )
  const done = answerer.answer(t)
  const session = sessions[0]!
  expect(session.asked[0]).toContain("it reports: edited 1 file\nSwitched to a template literal.")
  expect(session.asked[0]).toContain("is it escaped?")
  expect(session.positions[0]).toMatchObject({ path: "src/greet.ts", line: 2, hunkHeader: "@@ -1,5 +1,5 @@" })
  expect(answerer.pending("t1")).toBe("")

  session.events().text("Yes, ")
  expect(answerer.pending("t1")).toBe("Yes, ")
  session.answer("it is.")
  await done
  expect(answerer.answering("t1")).toBe(false)
  expect(appended).toEqual([
    { threadId: "t1", message: { author: "riff", at: "2026-12-14T12:00:00.000Z", body: "Yes, it is." } },
  ])
})

test("the streaming answer is reported as it grows, and ended only once the stored message has been read back", async () => {
  const { agent, sessions } = agents()
  const memory = memoryStore()
  const streamed: Array<[string, string | null]> = []
  let reloaded: () => void = () => {}
  const answerer = createThreadAnswerer({
    agent,
    source: SOURCE,
    files: () => files,
    store: memory.store,
    saved: () => new Promise<void>((resolve) => (reloaded = resolve)),
    streamed: (id, text) => void streamed.push([id, text]),
  })
  const done = answerer.answer(thread("t1", [msg("you", "why?")]))
  sessions[0]!.events().text("Be")
  sessions[0]!.events().text("cause.")
  sessions[0]!.events().answerDone({ interrupted: false })
  await flush()
  expect(memory.appended).toHaveLength(1)
  expect(streamed).toEqual([
    ["t1", ""],
    ["t1", "Be"],
    ["t1", "Because."],
  ])
  expect(answerer.pending("t1")).toBe("Because.")

  reloaded()
  await done
  expect(streamed.at(-1)).toEqual(["t1", null])
  expect(answerer.pending("t1")).toBeNull()
})

test("a PR-level thread goes with no position", () => {
  const { answerer, sessions } = setup()
  void answerer.answer(thread("pr", [msg("you", "ready to merge?")], { anchor: null }))
  expect(sessions[0]!.positions[0]).toBeNull()
  expect(sessions[0]!.asked[0]).toContain("on the PR as a whole")
})

test("the session id is saved on the thread, and the next question in it goes as what is new", async () => {
  const { answerer, sessions, patches, saved } = setup()
  const t = thread("t1", [msg("you", "why?")])
  const first = answerer.answer(t)
  const session = sessions[0]!
  session.events().sessionStarted?.("sess-1")
  await flush()
  expect(patches).toEqual([{ threadId: "t1", patch: { riffSessionId: "sess-1" } }])
  expect(saved).toContain("t1")
  session.answer("because.")
  await first

  const answer = { author: "riff" as const, at: "2026-12-14T12:00:00.000Z", body: "because." }
  const followUp = answerer.answer({ ...t, messages: [...t.messages, answer, msg("you", "and then?")] })
  expect(sessions).toHaveLength(1)
  expect(session.asked[1]).toStartWith("New in agent thread t1 since your last answer:")
  expect(session.asked[1]).toContain("and then?")
  expect(session.asked[1]).not.toContain("why?")
  session.answer("then this.")
  await followUp
})

test("a stored session is resumed and sent only what came after its last answer", () => {
  const { answerer, sessions } = setup()
  const t = thread(
    "t1",
    [msg("you", "first question"), msg("riff", "first answer"), msg("opencode", "Pushed a fix."), msg("you", "does it hold?")],
    { riffSessionId: "sess-1" },
  )
  void answerer.answer(t)
  const session = sessions[0]!
  expect(session.resumedWith()).toBe("sess-1")
  expect(session.asked[0]).toStartWith("New in agent thread t1")
  expect(session.asked[0]).toContain("Pushed a fix.")
  expect(session.asked[0]).toContain("does it hold?")
  expect(session.asked[0]).not.toContain("first question")
})

test("a stored session the agent lost starts over with the whole thread", () => {
  const { answerer, sessions } = setup()
  const t = thread("t1", [msg("you", "first question"), msg("riff", "first answer"), msg("you", "second")], {
    riffSessionId: "gone",
  })
  void answerer.answer(t)
  sessions[0]!.events().sessionLost?.()
  expect(sessions[0]!.closes()).toBe(1)
  expect(sessions).toHaveLength(2)
  expect(sessions[1]!.resumedWith()).toBeNull()
  expect(sessions[1]!.asked[0]).toStartWith("Agent thread t1")
  expect(sessions[1]!.asked[0]).toContain("first question")
  expect(sessions[1]!.asked[0]).toContain("second")
})

test("two threads answer independently, each in its own session", async () => {
  const { answerer, sessions, appended } = setup()
  const a = answerer.answer(thread("a", [msg("you", "question a")]))
  const b = answerer.answer(thread("b", [msg("you", "question b")]))
  expect(sessions).toHaveLength(2)
  expect(sessions[0]!.asked[0]).toContain("question a")
  expect(sessions[1]!.asked[0]).toContain("question b")

  sessions[1]!.events().text("b is")
  expect(answerer.pending("a")).toBe("")
  expect(answerer.pending("b")).toBe("b is")
  sessions[1]!.answer(" fine")
  await b
  expect(answerer.answering("a")).toBe(true)
  sessions[0]!.answer("a is fine")
  await a
  expect(appended.map((e) => [e.threadId, e.message.body])).toEqual([
    ["b", "b is fine"],
    ["a", "a is fine"],
  ])
})

test("a message sent while an answer streams is asked once that answer is written", async () => {
  const { answerer, sessions } = setup()
  const first = msg("you", "one")
  const t = thread("t1", [first])
  const done = answerer.answer(t)
  const later = msg("you", "two")
  void answerer.answer({ ...t, messages: [first, later] })
  const session = sessions[0]!
  expect(session.asked).toHaveLength(1)
  session.answer("answer one")
  await flush()
  expect(session.asked).toHaveLength(2)
  expect(session.asked[1]).toContain("two")
  expect(session.asked[1]).not.toContain("one\n")
  session.answer("answer two")
  await done
})

test("a failure becomes a note on the thread, forgets the session, and is not retried on its own", async () => {
  const { answerer, sessions, appended, patches } = setup()
  const t = thread("t1", [msg("you", "why?")], { riffSessionId: "sess-1" })
  const done = answerer.answer(t)
  sessions[0]!.events().failed({ kind: "not-logged-in" })
  await done
  expect(sessions[0]!.closes()).toBe(1)
  expect(sessions).toHaveLength(1)
  expect(patches).toContainEqual({ threadId: "t1", patch: { riffSessionId: null } })
  expect(appended).toHaveLength(1)
  expect(appended[0]!.message.author).toBe("riff")
  expect(appended[0]!.message.body).toStartWith("riff's agent could not answer.")
  expect(answerer.answering("t1")).toBe(false)

  void answerer.answer({ ...t, riffSessionId: undefined, messages: [...t.messages, appended[0]!.message, msg("you", "again")] })
  expect(sessions).toHaveLength(2)
  expect(sessions[1]!.resumedWith()).toBeNull()
  expect(sessions[1]!.asked[0]).toStartWith("Agent thread t1")
  expect(sessions[1]!.asked[0]).toContain("why?")
})

test("an interrupted answer keeps what was said, marked as stopped; one with nothing said leaves no message", async () => {
  const { answerer, sessions, appended } = setup()
  const t = thread("t1", [msg("you", "explain")])
  const done = answerer.answer(t)
  const session = sessions[0]!
  session.events().text("It starts")
  answerer.interrupt("t1")
  expect(session.interrupts()).toBe(1)
  session.events().answerDone({ interrupted: true })
  await done
  expect(appended[0]!.message.body).toBe(`It starts\n\n${INTERRUPTED_MARK}`)

  const next = answerer.answer({ ...t, messages: [...t.messages, appended[0]!.message, msg("you", "never mind")] })
  answerer.interrupt("t1")
  session.events().answerDone({ interrupted: true })
  await next
  expect(appended).toHaveLength(1)
  expect(answerer.pending("t1")).toBeNull()
})

test("interrupting a thread with no answer under way does nothing", () => {
  const { answerer, sessions } = setup()
  answerer.interrupt("nothing")
  expect(sessions).toHaveLength(0)
})

test("close ends every session and settles waiting answers", async () => {
  const { answerer, sessions } = setup()
  const a = answerer.answer(thread("a", [msg("you", "a")]))
  answerer.close()
  await a
  expect(sessions[0]!.closes()).toBe(1)
  expect(answerer.pending("a")).toBeNull()
})

/**
 * The thread files under a home of the test's own, every write kept so the
 * test waits for the session id's patch too: the answerer does not await it.
 */
function diskStore(home: string) {
  const files = threadFiles(home)
  const writes: Promise<unknown>[] = []
  const track = <T>(write: Promise<T>) => (writes.push(write), write)
  const store: ThreadStore = {
    appendMessage: (source, id, message) => track(files.appendMessage(source, id, message)),
    patchThread: (source, id, patch) => track(files.patchThread(source, id, patch)),
  }
  return { files, store, written: () => Promise.all(writes) }
}

test("against the thread files: the session id and the answer land on disk, and a new riff resumes from them", async () => {
  const home = await mkdtemp(join(tmpdir(), "riff-thread-answer-"))
  try {
    const source = "gh:owner/repo#7"
    const disk = diskStore(home)
    const created = await disk.files.createThread(source, {
      anchor: { filename: "src/greet.ts", line: 2, side: "RIGHT" },
      message: msg("you", "why?"),
    })
    const first = agents()
    const answerer = createThreadAnswerer({ agent: first.agent, source, files: () => files, store: disk.store })
    const done = answerer.answer(created)
    first.sessions[0]!.events().sessionStarted?.("sess-disk")
    first.sessions[0]!.answer("because.")
    await done
    await disk.written()

    const stored = (await disk.files.loadAgentThread(source, created.id))!
    expect(stored.riffSessionId).toBe("sess-disk")
    expect(stored.messages.map((m) => [m.author, m.body])).toEqual([
      ["you", "why?"],
      ["riff", "because."],
    ])

    const again = agents()
    const restarted = createThreadAnswerer({ agent: again.agent, source, files: () => files, store: disk.store })
    void restarted.answer({ ...stored, messages: [...stored.messages, msg("you", "sure?")] })
    expect(again.sessions[0]!.resumedWith()).toBe("sess-disk")
    expect(again.sessions[0]!.asked[0]).toStartWith("New in agent thread")
    expect(again.sessions[0]!.asked[0]).not.toContain("why?")
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
