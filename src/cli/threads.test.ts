import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { appendMessage, createThread, loadAgentThreads, patchThread, toggleReaction } from "../storage/agent-threads"
import type { AgentThreadAnchor } from "../features/agent-threads/types"
import { hashLine } from "../utils/line-hash"
import { parseAnchor, prSource, runThreadsCli, threadDrift, type ThreadsDeps } from "./threads"
import { anchorContextOf } from "../utils/anchor-context"
import { clearReviewKeys, setReviewKey } from "../storage/review-key"

const roots: string[] = []

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function withHome<T>(run: () => Promise<T>): Promise<T> {
  const home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-threads-cli-"))
  roots.push(root)
  process.env.HOME = root
  try {
    return await run()
  } finally {
    process.env.HOME = home
  }
}

const SOURCE = "gh:owner/repo#7"
const NOW = "2026-12-14T12:00:00.000Z"
const anchor: AgentThreadAnchor = { filename: "src/a.ts", line: 12, side: "RIGHT" }

function cli(overrides: Partial<ThreadsDeps> = {}) {
  const out: string[] = []
  const error: string[] = []
  const deps: Partial<ThreadsDeps> = {
    currentPr: async () => SOURCE,
    keySource: async () => null,
    now: () => NOW,
    readSource: async (filename) => (filename === "src/c.ts" ? "one\ntwo\nthree\n  four\nfive\n\tsix  \n" : null),
    readBase: async () => null,
    out: (line) => out.push(line),
    error: (line) => error.push(line),
    ...overrides,
  }
  return { out, error, run: (...argv: string[]) => runThreadsCli(argv, deps) }
}

async function seed() {
  await createThread(SOURCE, {
    id: "3f9c2a1e-0000-4000-8000-000000000001",
    anchor,
    message: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "/opencode why\nis this nested?" },
  })
  await createThread(SOURCE, {
    id: "77aa0000-0000-4000-8000-000000000002",
    anchor: { filename: "src/b.ts", line: 5, startLine: 3, side: "RIGHT" },
    message: { author: "you", at: "2026-12-14T11:00:00.000Z", body: "rename this" },
  })
}

describe("prSource", () => {
  test("a link, owner/repo#N and gh:owner/repo#N all name the PR's store", () => {
    expect(prSource("https://github.com/owner/repo/pull/7/files#r1")).toBe(SOURCE)
    expect(prSource("owner/repo#7")).toBe(SOURCE)
    expect(prSource("gh:owner/repo#7")).toBe(SOURCE)
    expect(prSource("owner/repo")).toBeNull()
    expect(prSource("owner/repo#0")).toBeNull()
  })
})

describe("parseAnchor", () => {
  test("a line, a range, the PR, and anything else", () => {
    expect(parseAnchor("./src/a.ts:12")).toEqual(anchor)
    expect(parseAnchor("src/a.ts:10-12")).toEqual({ ...anchor, startLine: 10 })
    expect(parseAnchor("pr")).toBeNull()
    expect(parseAnchor("src/a.ts")).toBeUndefined()
    expect(parseAnchor("src/a.ts:0")).toBeUndefined()
    expect(parseAnchor("src/a.ts:12-10")).toBeUndefined()
  })
})

describe("riff threads list", () => {
  test("one line per thread: short id, anchor, state, last message", async () => {
    await withHome(async () => {
      await seed()
      const { out, run } = cli()
      expect(await run("list")).toBe(0)
      expect(out).toEqual([
        "3f9c2a1e  src/a.ts:12  [idle]  you: /opencode why",
        "77aa0000  src/b.ts:3-5  [idle]  you: rename this",
      ])
    })
  })

  test("--json carries the full id and the last message whole", async () => {
    await withHome(async () => {
      await seed()
      const { out, run } = cli()
      expect(await run("list", "--json")).toBe(0)
      const listed = JSON.parse(out.join("\n"))
      expect(listed[0]).toEqual({
        id: "3f9c2a1e-0000-4000-8000-000000000001",
        anchor,
        // Written without a hash: nothing says where its line went.
        drift: null,
        state: "idle",
        resolved: false,
        summary: null,
        lastMessage: { author: "you", at: "2026-12-14T10:00:00.000Z", body: "/opencode why\nis this nested?" },
      })
    })
  })

  test("list --json says where each thread's line is now: the checkout for the new side, the PR's base for the old", async () => {
    await withHome(async () => {
      const hashed = (filename: string, line: number, text: string, side: "LEFT" | "RIGHT" = "RIGHT") => ({
        filename,
        line,
        side,
        anchorHash: hashLine(text),
      })
      const say = { author: "you" as const, at: "2026-12-14T10:00:00.000Z", body: "why" }
      await createThread(SOURCE, { id: "a0000000-0000-4000-8000-000000000001", anchor: hashed("src/c.ts", 1, "one"), message: say })
      await createThread(SOURCE, {
        id: "a0000000-0000-4000-8000-000000000002",
        anchor: { ...hashed("src/c.ts", 2, "three"), startLine: 1 },
        message: say,
      })
      await createThread(SOURCE, { id: "a0000000-0000-4000-8000-000000000003", anchor: hashed("src/c.ts", 2, "gone"), message: say })
      await createThread(SOURCE, { id: "a0000000-0000-4000-8000-000000000004", anchor: hashed("src/c.ts", 1, "old", "LEFT"), message: say })
      await createThread(SOURCE, { id: "a0000000-0000-4000-8000-000000000005", anchor: null, message: say })
      const bases: string[] = []
      const { out, run } = cli({
        readBase: async (source, filename) => {
          bases.push(`${source} ${filename}`)
          return "base\nold\n"
        },
      })
      expect(await run("list", "--json")).toBe(0)
      const drifts = Object.fromEntries(JSON.parse(out.join("\n")).map((t: { id: string; drift: unknown }) => [t.id.slice(-1), t.drift]))
      expect(drifts).toEqual({
        "1": { state: "here", line: 1 },
        "2": { state: "moved", line: 3, startLine: 2 },
        "3": { state: "lost", line: null },
        "4": { state: "moved", line: 2 },
        "5": null,
      })
      // The base is read for the old side alone, once per file.
      expect(bases).toEqual([`${SOURCE} src/c.ts`])
    })
  })

  test("a thread whose line was changed reports the lines that replaced it, and one whose line was deleted lost", () => {
    const before = ["a", "b", "c", "best", "d", "e", "f"]
    const anchor = { filename: "src/c.ts", line: 4, side: "RIGHT" as const, anchorHash: hashLine("best"), anchorContext: anchorContextOf(before, 4, 4) }
    expect(threadDrift(anchor, ["a", "b", "c", "max", "max2", "d", "e", "f"].join("\n"))).toEqual({ state: "changed", line: 5, startLine: 4 })
    expect(threadDrift(anchor, ["a", "b", "c", "d", "e", "f"].join("\n"))).toEqual({ state: "lost", line: null })
  })

  test("--pr picks the store; without it the checkout's PR does", async () => {
    await withHome(async () => {
      await seed()
      const other = cli({ currentPr: async () => "gh:owner/repo#8" })
      expect(await other.run("list")).toBe(0)
      expect(other.out).toEqual(["No agent threads on gh:owner/repo#8"])

      const flagged = cli({ currentPr: async () => "gh:owner/repo#8" })
      expect(await flagged.run("list", "--pr", "https://github.com/owner/repo/pull/7")).toBe(0)
      expect(flagged.out).toHaveLength(2)
    })
  })

  test("no PR for the branch and no --pr says so", async () => {
    const { error, run } = cli({
      currentPr: async () => {
        throw new Error("no PR associated with 'main'")
      },
    })
    expect(await run("list")).toBe(1)
    expect(error[0]).toContain("pass --pr")
  })
})

describe("riff threads reactions", () => {
  /** A thread you asked and opencode answered, the reviewer's 👍 and 👀 on the answer and ❤️ on the question. */
  async function reacted() {
    const thread = await createThread(SOURCE, { id: "5e5e0000-0000-4000-8000-000000000009", anchor, message: { author: "you", at: "2026-12-14T11:00:00.000Z", body: "fix it" } })
    const answer = await appendMessage(SOURCE, thread.id, { author: "opencode", at: "2026-12-14T11:00:05.000Z", body: "Fixed. Push?" })
    await toggleReaction(SOURCE, thread.id, answer, "eyes")
    await toggleReaction(SOURCE, thread.id, answer, "+1")
    await toggleReaction(SOURCE, thread.id, thread.messages[0]!.file!, "heart")
    return thread
  }

  test("list puts the last message's reactions after it; --json gives them as GitHub names them, without the file", async () => {
    await withHome(async () => {
      await reacted()
      const listed = cli()
      await listed.run("list")
      expect(listed.out).toEqual(["5e5e0000  src/a.ts:12  [idle]  opencode: Fixed. Push?  👍 👀"])
      const json = cli()
      await json.run("list", "--json")
      expect(JSON.parse(json.out[0]!)[0].lastMessage).toEqual({ author: "opencode", at: "2026-12-14T11:00:05.000Z", body: "Fixed. Push?", reactions: ["+1", "eyes"] })
    })
  })

  test("show prints the thread whole, each message's reactions under it", async () => {
    await withHome(async () => {
      await reacted()
      const shown = cli()
      expect(await shown.run("show", "5e5e")).toBe(0)
      expect(shown.out[0]).toBe(
        [
          "5e5e0000  src/a.ts:12  [idle]  opencode: Fixed. Push?  👍 👀",
          "",
          "you · 2026-12-14T11:00:00.000Z",
          "fix it",
          "reactions: ❤️",
          "",
          "opencode · 2026-12-14T11:00:05.000Z",
          "Fixed. Push?",
          "reactions: 👍 👀",
        ].join("\n")
      )
      const json = cli()
      await json.run("show", "5e5e", "--json")
      expect(JSON.parse(json.out[0]!).messages.map((m: { reactions?: string[] }) => m.reactions)).toEqual([["heart"], ["+1", "eyes"]])
      expect(await cli().run("show")).toBe(2)
    })
  })
})

describe("riff threads reply", () => {
  test("appends the text as opencode, found by id prefix", async () => {
    await withHome(async () => {
      await seed()
      const { out, run } = cli()
      expect(await run("reply", "3f9c", "Because", "of the guard.")).toBe(0)
      expect(out).toEqual(["Replied on 3f9c2a1e"])
      const [thread] = await loadAgentThreads(SOURCE)
      expect(thread!.messages.at(-1)).toEqual({ author: "opencode", at: NOW, body: "Because of the guard.", file: expect.any(String) })
    })
  })

  test("ends a thread waiting on opencode done; an idle or failed one keeps its state", async () => {
    // As on Dg.GalaxusAbos#1827: the subagent answered with `riff threads reply`, and the thread said queued under the answer.
    await withHome(async () => {
      await seed()
      const ids = ["3f9c2a1e-0000-4000-8000-000000000001", "77aa0000-0000-4000-8000-000000000002"]
      await patchThread(SOURCE, ids[0]!, { state: "queued" })
      await patchThread(SOURCE, ids[1]!, { state: "failed", summary: "boom" })
      const { run } = cli()
      expect(await run("reply", "3f9c", "No. Dropped the policy. Want me to push?")).toBe(0)
      expect(await run("reply", "77aa", "Too late.")).toBe(0)
      const threads = await loadAgentThreads(SOURCE)
      expect(threads.find((t) => t.id === ids[0])).toMatchObject({ state: "done" })
      expect(threads.find((t) => t.id === ids[1])).toMatchObject({ state: "failed", summary: "boom" })
      await patchThread(SOURCE, ids[0]!, { state: "working" })
      expect(await run("reply", "3f9c", "Again.")).toBe(0)
      expect((await loadAgentThreads(SOURCE)).find((t) => t.id === ids[0])).toMatchObject({ state: "done" })
    })
  })

  test("an unknown id, an ambiguous one, and no text are errors", async () => {
    await withHome(async () => {
      await seed()
      const { error, run } = cli()
      expect(await run("reply", "nope", "hi")).toBe(1)
      expect(await run("reply", "", "hi")).toBe(2)
      expect(await run("reply", "3f9c")).toBe(2)
      await createThread(SOURCE, { id: "3f9cffff-0000-4000-8000-000000000003", anchor })
      expect(await run("reply", "3f9c", "hi")).toBe(1)
      expect(error.join("\n")).toContain("3f9c names 2 threads")
    })
  })
})

describe("riff threads react", () => {
  const ID = "3f9c2a1e-0000-4000-8000-000000000001"
  const reactedOf = async () => (await loadAgentThreads(SOURCE)).find((t) => t.id === ID)!

  test("👀 goes on the reviewer's last message and makes the thread working, ✅ done; list and show say so", async () => {
    await withHome(async () => {
      await seed()
      await appendMessage(SOURCE, ID, { author: "opencode", at: "2026-12-14T10:00:05.000Z", body: "Which one?" })
      await appendMessage(SOURCE, ID, { author: "you", at: "2026-12-14T10:01:00.000Z", body: "/oc the outer" })
      await patchThread(SOURCE, ID, { state: "queued" })
      const { out, run } = cli()
      expect(await run("react", "3f9c", "👀")).toBe(0)
      expect(out).toEqual(["Reacted 👀 on 3f9c2a1e"])
      let thread = await reactedOf()
      expect(thread.state).toBe("working")
      expect(thread.messages.map((m) => m.agentReactions)).toEqual([undefined, undefined, ["eyes"]])

      expect(await run("react", "3f9c", "done")).toBe(0)
      thread = await reactedOf()
      expect(thread.state).toBe("done")
      expect(thread.messages[2]!.agentReactions).toEqual(["eyes", "done"])
      const listed = cli()
      await listed.run("list")
      expect(listed.out[0]).toBe("3f9c2a1e  src/a.ts:12  [done]  you: /oc the outer  👀 ✅")
    })
  })

  test("❌ makes it failed and takes ✅ off; --message picks another message; a bad emoji or number is a usage error", async () => {
    await withHome(async () => {
      await seed()
      await patchThread(SOURCE, ID, { state: "working", summary: "stale reason" })
      const { error, run } = cli()
      expect(await run("react", "3f9c", "✅")).toBe(0)
      expect(await run("react", "3f9c", ":x:")).toBe(0)
      const thread = await reactedOf()
      expect(thread).toMatchObject({ state: "failed", summary: null })
      expect(thread.messages[0]!.agentReactions).toEqual(["failed"])

      expect(await run("react", "3f9c", "👍")).toBe(2)
      expect(error.join("\n")).toContain("react takes 👀 (eyes), ✅ (done) or ❌ (failed), not 👍")
      expect(await run("react", "3f9c", "👀", "--message", "4")).toBe(2)
      expect(await run("react", "3f9c", "👀", "--message", "0")).toBe(0)
      expect((await reactedOf()).messages[0]!.agentReactions).toEqual(["eyes", "failed"])
    })
  })

  test("a stored queued the transport writes after 👀 reads as working, and one after ✅ as done", async () => {
    await withHome(async () => {
      await seed()
      const { run } = cli()
      await run("react", "3f9c", "👀")
      await patchThread(SOURCE, ID, { state: "queued" })
      expect((await reactedOf()).state).toBe("working")
      await run("react", "3f9c", "✅")
      await patchThread(SOURCE, ID, { state: "working" })
      expect((await reactedOf()).state).toBe("done")
      // A new message of the reviewer's has no reaction yet: it waits again.
      await appendMessage(SOURCE, ID, { author: "you", at: "2026-12-14T10:02:00.000Z", body: "/oc and the inner" })
      await patchThread(SOURCE, ID, { state: "queued" })
      expect((await reactedOf()).state).toBe("queued")
    })
  })
})

describe("riff threads resolve", () => {
  test("marks the thread resolved and leaves the others", async () => {
    await withHome(async () => {
      await seed()
      const { out, run } = cli()
      expect(await run("resolve", "77aa0000")).toBe(0)
      expect(out).toEqual(["Resolved 77aa0000"])
      const threads = await loadAgentThreads(SOURCE)
      expect(threads.map((t) => t.resolved)).toEqual([false, true])
      expect(threads[1]!.messages).toHaveLength(1)
    })
  })
})

describe("riff threads new", () => {
  test("starts a thread on the line with the text as opencode and prints its id", async () => {
    await withHome(async () => {
      const { out, run } = cli()
      expect(await run("new", "src/c.ts:4-6", "This leaks", "--pr", "owner/repo#7")).toBe(0)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(out).toEqual([thread!.id])
      expect(thread!.anchor).toEqual({
        filename: "src/c.ts",
        line: 6,
        startLine: 4,
        side: "RIGHT",
        anchorHash: hashLine("six"),
        // The file ends in a newline, so the empty line after it is the one below.
        anchorContext: { above: ["one", "two", "three"].map(hashLine), below: [hashLine("")] },
      })
      expect(thread!.messages).toEqual([{ author: "opencode", at: NOW, body: "This leaks", file: expect.any(String) }])
    })
  })

  test("pr starts a thread on the PR as a whole", async () => {
    await withHome(async () => {
      const { out, run } = cli()
      expect(await run("new", "pr", "Ready", "for", "review")).toBe(0)
      const [thread] = await loadAgentThreads(SOURCE)
      expect(out).toEqual([thread!.id])
      expect(thread!.anchor).toBeNull()
      expect(thread!.messages).toEqual([{ author: "opencode", at: NOW, body: "Ready for review", file: expect.any(String) }])
      const listed = cli()
      await listed.run("list")
      expect(listed.out).toEqual([`${thread!.id.slice(0, 8)}  pr  [idle]  opencode: Ready for review`])
    })
  })

  test("a bad anchor, a file it cannot read and a line past its end are usage errors", async () => {
    await withHome(async () => {
      const { error, run } = cli()
      expect(await run("new", "src/c.ts", "x")).toBe(2)
      expect(await run("new", "src/missing.ts:1", "x")).toBe(2)
      expect(await run("new", "src/c.ts:9", "x")).toBe(2)
      expect(error).toContain("riff threads new: cannot read src/missing.ts")
      expect(error).toContain("riff threads new: src/c.ts has 7 lines, not 9")
      expect(await loadAgentThreads(SOURCE)).toEqual([])
    })
  })
})

test("an unknown command and a dangling --pr are usage errors", async () => {
  const { run } = cli()
  expect(await run("frobnicate")).toBe(2)
  expect(await run("list", "--pr")).toBe(2)
  expect(await run("list", "--pr", "nonsense")).toBe(2)
})

describe("--pr owner/repo@bookmark", () => {
  test("names the local changes' store, which the PR on that bookmark shares", async () => {
    await withHome(async () => {
      try {
        setReviewKey(SOURCE, { owner: "owner", repo: "repo", name: "feat/greet" })
        await seed()
        const { out, error, run } = cli({ currentPr: async () => Promise.reject(new Error("not asked")) })
        expect(await run("list", "--pr", "owner/repo@feat/greet")).toBe(0)
        expect(error).toEqual([])
        expect(out.join("\n")).toContain("rename this")
        expect(await run("new", "pr", "from the checkout", "--pr", "owner/repo@feat/greet")).toBe(0)
        expect((await loadAgentThreads(SOURCE)).map((t) => t.messages[0]!.body)).toContain("from the checkout")
      } finally {
        clearReviewKeys()
      }
    })
  })
})
