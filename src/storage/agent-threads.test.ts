import { test, expect, describe, afterAll } from "bun:test"
import { mkdtemp, readdir, readFile, rm, utimes, writeFile, mkdir } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import {
  agentThreadsDir,
  appendMessage,
  createThread,
  loadAgentThreads,
  patchThread,
  setThreadState,
  toggleReaction,
} from "./agent-threads"
import type { AgentThreadAnchor } from "../features/agent-threads/types"

const roots: string[] = []

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-threads-"))
  roots.push(root)
  process.env.HOME = root
  try {
    return await run(root)
  } finally {
    process.env.HOME = home
  }
}

const SOURCE = "gh:owner/repo#7"
const anchor: AgentThreadAnchor = {
  filename: "src/a.ts",
  line: 12,
  startLine: 10,
  side: "RIGHT",
  anchorHash: "abc123",
}

describe("agent thread store", () => {
  test("the lines around an anchor are stored with it, an empty side included", async () => {
    await withHome(async () => {
      const withContext: AgentThreadAnchor = { ...anchor, anchorContext: { above: [], below: ["0123456789abcdef", "fedcba9876543210"] } }
      await createThread(SOURCE, { id: "t1", anchor: withContext, message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "hi" } })
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.anchor).toEqual(withContext)
    })
  })

  test("a thread and its messages round-trip through the PR's store", async () => {
    await withHome(async (home) => {
      const created = await createThread(SOURCE, {
        id: "t1",
        anchor,
        message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "why is this:\n  nested?" },
      })
      await appendMessage(SOURCE, "t1", { author: "riff", at: "2026-12-14T10:00:05.000Z", body: "Because." })
      await patchThread(SOURCE, "t1", {
        state: "done",
        summary: "edited 3 files: a.ts, b.ts",
        opencodeChildId: "ses_child",
        riffSessionId: "sdk_1",
        resolved: true,
      })

      const dir = join(home, ".riff", "gh-owner-repo-7", "agent-threads", "t1")
      expect((await readdir(dir)).filter((f) => f !== "thread.md")).toHaveLength(2)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread).toEqual({
        ...created,
        resolved: true,
        state: "done",
        summary: "edited 3 files: a.ts, b.ts",
        opencodeChildId: "ses_child",
        riffSessionId: "sdk_1",
        messages: [
          { author: "you", at: "2026-12-14T10:00:00.000Z", body: "why is this:\n  nested?", file: created.messages[0]!.file },
          { author: "riff", at: "2026-12-14T10:00:05.000Z", body: "Because.", file: expect.stringMatching(/^20261214T100005\.000Z-riff-[0-9a-f]{8}\.md$/) },
        ],
      })
      expect(thread!.createdAt).toBe("2026-12-14T10:00:00.000Z")
    })
  })

  test("a thread stored as failed for want of a subagent loads as queued; other failures stay failed", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      await patchThread(SOURCE, "t1", { state: "failed", summary: "opencode finished without starting a subagent for this thread" })
      await createThread(SOURCE, { id: "t2", anchor })
      await patchThread(SOURCE, "t2", { state: "failed", summary: "opencode failed before starting a subagent: boom" })
      const threads = await loadAgentThreads(SOURCE)
      expect(threads.map((t) => [t.id, t.state, t.summary])).toEqual([
        ["t1", "queued", null],
        ["t2", "failed", "opencode failed before starting a subagent: boom"],
      ])
    })
  })

  test("a queued or working keeps when it was written; any other state drops it", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      await patchThread(SOURCE, "t1", { state: "queued", stateAt: "2026-12-16T14:41:05.500Z" })
      expect((await loadAgentThreads(SOURCE))[0]!.stateAt).toBe("2026-12-16T14:41:05.500Z")
      await patchThread(SOURCE, "t1", { state: "done" })
      expect((await loadAgentThreads(SOURCE))[0]!.stateAt).toBeUndefined()
    })
  })

  test("a queued or working stored before opencode's reply loads as done; one stored after it stands", async () => {
    await withHome(async () => {
      for (const id of ["before", "after"]) {
        await createThread(SOURCE, { id, anchor, message: { author: "you", at: "2026-12-16T10:00:00.000Z", body: "/oc fix" } })
        await appendMessage(SOURCE, id, { author: "opencode", at: "2026-12-16T10:01:00.000Z", body: "Queued behind aa92bdc2." })
      }
      await patchThread(SOURCE, "before", { state: "working", stateAt: "2026-12-16T10:00:30.000Z", summary: "starting a session" })
      await patchThread(SOURCE, "after", { state: "working", stateAt: "2026-12-16T10:02:00.000Z" })
      const threads = await loadAgentThreads(SOURCE)
      expect(threads.map((t) => [t.id, t.state, t.summary, t.stateAt])).toEqual([
        ["after", "working", null, "2026-12-16T10:02:00.000Z"],
        ["before", "done", null, undefined],
      ])
    })
  })

  test("messages come back by time, whatever order they were written in", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:03.000Z", body: "three" })
      await appendMessage(SOURCE, "t1", { author: "you", at: "2026-12-14T10:00:01.000Z", body: "one" })
      await appendMessage(SOURCE, "t1", { author: "riff", at: "2026-12-14T10:00:02.000Z", body: "two" })
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages.map((m) => m.body)).toEqual(["one", "two", "three"])
    })
  })

  test("threads come back oldest first", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "b", anchor, createdAt: "2026-12-14T11:00:00.000Z" })
      await createThread(SOURCE, { id: "a", anchor, createdAt: "2026-12-14T12:00:00.000Z" })
      expect((await loadAgentThreads(SOURCE)).map((t) => t.id)).toEqual(["b", "a"])
    })
  })

  test("two writers appending in the same millisecond both keep their message", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const at = "2026-12-14T10:00:00.000Z"
      const writers = Array.from({ length: 20 }, (_, i) =>
        appendMessage(SOURCE, "t1", { author: i % 2 ? "riff" : "opencode", at, body: `m${i}` })
      )
      const names = await Promise.all(writers)
      expect(new Set(names).size).toBe(20)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages.map((m) => m.body).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `m${i}`).sort())
    })
  })

  test("a broken thread or message is skipped, not thrown", async () => {
    await withHome(async () => {
      await createThread(SOURCE, {
        id: "good",
        anchor,
        message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "hi" },
      })
      const root = agentThreadsDir(SOURCE)
      await writeFile(join(root, "good", "20261214T100001.000Z-riff-zz.md"), "no frontmatter at all")
      await writeFile(join(root, "good", "20261214T100002.000Z-bot-zz.md"), "---\nauthor: bot\nat: 2026-12-14T10:00:02Z\n---\n\nwho")
      await mkdir(join(root, "broken"), { recursive: true })
      await writeFile(join(root, "broken", "thread.md"), "---\nstate: done\n---\n")
      await mkdir(join(root, "bad-anchor"), { recursive: true })
      await writeFile(
        join(root, "bad-anchor", "thread.md"),
        "---\nanchor:\n  line: 3\ncreatedAt: 2026-12-14T10:00:00.000Z\n---\n"
      )
      await mkdir(join(root, "empty"), { recursive: true })
      await writeFile(join(root, "stray.txt"), "x")

      const threads = await loadAgentThreads(SOURCE)
      expect(threads.map((t) => t.id)).toEqual(["good"])
      expect(threads[0]!.messages.map((m) => m.body)).toEqual(["hi"])
    })
  })

  test("no folder yet is no threads", async () => {
    await withHome(async () => {
      expect(await loadAgentThreads(SOURCE)).toEqual([])
    })
  })

  test("a patch keeps fields it does not know and leaves no temp file behind", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor, createdAt: "2026-12-14T10:00:00.000Z" })
      const path = join(agentThreadsDir(SOURCE), "t1", "thread.md")
      const original = await readFile(path, "utf8")
      await writeFile(path, original.replace("---\n", "---\nfuture: kept\nlabels:\n  a: 1\n"))
      await patchThread(SOURCE, "t1", { summary: "ok", opencodeChildId: "c1" })
      await writeFile(path, (await readFile(path, "utf8")).replace("opencode:\n", "opencode:\n  later: yes\n"))
      await setThreadState(SOURCE, "t1", "working")
      await patchThread(SOURCE, "t1", { opencodeChildId: null })

      const text = await readFile(path, "utf8")
      expect(text).toContain("future: kept")
      expect(text).toContain("labels:\n  a: 1")
      expect(text).toContain("  later: yes")
      expect(text).not.toContain("childId")
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.state).toBe("working")
      expect(thread!.summary).toBe("ok")
      expect(thread!.opencodeChildId).toBeUndefined()
      expect((await readdir(join(agentThreadsDir(SOURCE), "t1"))).filter((f) => f.endsWith(".tmp"))).toEqual([])
    })
  })

  test("thread.md reads as plain frontmatter", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor, createdAt: "2026-12-14T10:00:00.000Z" })
      await patchThread(SOURCE, "t1", { summary: "fixed: the null case" })
      expect(await readFile(join(agentThreadsDir(SOURCE), "t1", "thread.md"), "utf8")).toBe(
        [
          "---",
          "anchor:",
          "  filename: src/a.ts",
          "  line: 12",
          "  startLine: 10",
          "  side: RIGHT",
          "anchorHash: abc123",
          "createdAt: 2026-12-14T10:00:00.000Z",
          "resolved: false",
          "state: idle",
          "opencode:",
          "  summary: fixed: the null case",
          "---",
          "",
        ].join("\n")
      )
    })
  })

  test("a thread without an anchor is about the PR as a whole", async () => {
    await withHome(async () => {
      const created = await createThread(SOURCE, {
        id: "pr1",
        message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "summarise the PR" },
      })
      expect(created.anchor).toBeNull()
      expect(await readFile(join(agentThreadsDir(SOURCE), "pr1", "thread.md"), "utf8")).toBe(
        ["---", "createdAt: 2026-12-14T10:00:00.000Z", "resolved: false", "state: idle", "---", ""].join("\n")
      )
      await patchThread(SOURCE, "pr1", { state: "working" })
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread).toEqual({ ...created, state: "working", stateAt: expect.any(String) })
    })
  })

  test("a patch can move a thread onto the PR as a whole and back onto a line", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor, createdAt: "2026-12-14T10:00:00.000Z" })
      await patchThread(SOURCE, "t1", { anchor: null })
      const path = join(agentThreadsDir(SOURCE), "t1", "thread.md")
      expect(await readFile(path, "utf8")).not.toContain("anchor")
      expect((await loadAgentThreads(SOURCE))[0]!.anchor).toBeNull()
      await patchThread(SOURCE, "t1", { anchor })
      expect((await loadAgentThreads(SOURCE))[0]!.anchor).toEqual(anchor)
    })
  })

  test("patches from two writers at once both land", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const patches = Array.from({ length: 10 }, (_, i) => [
        patchThread(SOURCE, "t1", { state: i % 2 ? "working" : "queued", summary: `s${i}` }),
        patchThread(SOURCE, "t1", { resolved: true }),
      ]).flat()
      await Promise.all(patches)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.resolved).toBe(true)
      expect(thread!.summary).toMatch(/^s\d$/)
      expect((await readdir(join(agentThreadsDir(SOURCE), "t1"))).sort()).toEqual(["thread.md"])
    })
  })

  test("a lock left behind by a writer that died is broken once stale", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const lock = join(agentThreadsDir(SOURCE), "t1", ".thread.md.lock")
      await writeFile(lock, "")
      const old = new Date(Date.now() - 60_000)
      await utimes(lock, old, old)
      await patchThread(SOURCE, "t1", { resolved: true })
      expect((await loadAgentThreads(SOURCE))[0]!.resolved).toBe(true)
    })
  })

  test("a reaction is kept beside the messages, by the message's file, and comes back on its message", async () => {
    await withHome(async () => {
      const created = await createThread(SOURCE, { id: "t1", anchor, message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "fix it" } })
      const answer = await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?" })
      expect(await toggleReaction(SOURCE, "t1", answer, "heart")).toEqual(["heart"])
      // Kept in REACTION_CONTENT's order, however they were added.
      expect(await toggleReaction(SOURCE, "t1", answer, "+1")).toEqual(["+1", "heart"])

      const dir = join(agentThreadsDir(SOURCE), "t1")
      expect(await readFile(join(dir, "reactions.md"), "utf8")).toBe(`---\n${answer}: +1 heart\n---\n`)
      // The message files are as they were written.
      expect(await readFile(join(dir, answer), "utf8")).toBe("---\nauthor: opencode\nat: 2026-12-14T10:00:05.000Z\n---\n\nPush?\n")
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages).toEqual([
        { ...created.messages[0]! },
        { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?", file: answer, reactions: ["+1", "heart"] },
      ])
    })
  })

  test("toggling a reaction again takes it off, and the last one off leaves the message without reactions", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const answer = await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?" })
      await toggleReaction(SOURCE, "t1", answer, "+1")
      await toggleReaction(SOURCE, "t1", answer, "eyes")
      expect(await toggleReaction(SOURCE, "t1", answer, "+1")).toEqual(["eyes"])
      expect(await toggleReaction(SOURCE, "t1", answer, "eyes")).toEqual([])
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages[0]!.reactions).toBeUndefined()
      expect(thread!.messages).toHaveLength(1)
    })
  })

  test("a reaction riff does not know, or on a message that is gone, is left out", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const answer = await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?" })
      await writeFile(join(agentThreadsDir(SOURCE), "t1", "reactions.md"), `---\n${answer}: thumbsup -1\ngone.md: +1\n---\n`)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages.map((m) => m.reactions)).toEqual([["-1"]])
    })
  })

  test("reactions toggled from two writers at once all land", async () => {
    await withHome(async () => {
      await createThread(SOURCE, { id: "t1", anchor })
      const answer = await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Push?" })
      await Promise.all((["+1", "-1", "laugh", "heart", "rocket", "eyes"] as const).map((content) => toggleReaction(SOURCE, "t1", answer, content)))
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages[0]!.reactions).toEqual(["+1", "-1", "laugh", "heart", "rocket", "eyes"])
    })
  })
})
