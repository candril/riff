import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { sendAgentMessage } from "../features/agent-threads/compose"
import { terseRules } from "../features/agent-threads/invite"
import type { PrHead } from "../features/agent-threads/start-session"
import { createAgentThreadsState } from "../features/agent-threads/state"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession, SessionCandidate } from "../providers/opencode/cardo"
import { createSessionPickerState, type SessionPickerSnapshot } from "../features/agent-threads/session-picker-state"
import { loadOpencodeLink, saveOpencodeLink } from "../storage/opencode-link"
import { createFakeTransport, type FakeTransport } from "../providers/opencode/fake-transport"
import { loadAgentThread, loadAgentThreads } from "../storage/agent-threads"
import { TWO_FILES } from "../testing/diffs"
import { parseDiff } from "../utils/diff-parser"
import { clearReviewKeys, setReviewKey } from "../storage/review-key"
import { createAgentDispatch } from "./agent-dispatch"

const SOURCE = "gh:owner/repo#7"
const PR: PrHead = {
  owner: "owner",
  repo: "repo",
  number: 7,
  url: "https://github.com/owner/repo/pull/7",
  title: "Greets",
  headRef: "feat/greet",
  fork: null,
}
const WORKSPACE = "/src/agents/repo-pr-7"
const anchor = { filename: "src/greet.ts", line: 2, side: "RIGHT" as const }

const roots: string[] = []
let home: string | undefined
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-start-"))
  roots.push(root)
  process.env.HOME = root
})
afterEach(() => {
  clearReviewKeys()
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function eventually(check: () => Promise<void> | void) {
  for (let waited = 0; ; waited += 5) {
    try {
      return await check()
    } catch (error) {
      if (waited >= 2000) throw error
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
}

const SERVICE = "http://127.0.0.1:4096"
const candidate = (sessionID: string, directory: string, reasons: SessionCandidate["reasons"], title = sessionID): SessionCandidate => ({
  sessionID,
  directory,
  service: SERVICE,
  title,
  updated: 1_000,
  reasons,
})
const MENTIONED = candidate("ses_main", "/src/repo", ["mentioned"], "Talked about it")
const ON_BRANCH = candidate("ses_ws", "/src/agents/feat-greet", ["branch"], "Works on it")

/** What the reader does in the picker: the row to pick (the last is New session), or Esc. */
type Answer = number | "new" | "esc"

interface Options {
  answers?: Answer[]
  clone?: string | null
  existing?: string[]
  tmux?: boolean
  /** Local changes keyed by their bookmark, in this checkout: no PR. */
  local?: string
  /** What cardo lists for the PR. */
  candidates?: SessionCandidate[]
  checkouts?: string[]
  /** Sessions opencode's server still has; every candidate and every started one by default. */
  gone?: string[]
  /** No opencode server to try at all. */
  offline?: boolean
}

/** Every outside effect the start has, logged in the order it happened; nothing real runs. */
function setup(options: Options = {}) {
  const source = options.local ? "local" : SOURCE
  if (options.local) setReviewKey("local", { owner: "owner", repo: "repo", name: "feat/greet" })
  const agentThreads = createAgentThreadsState(() => loadAgentThreads(source))
  const riff = fakeAgent()
  const log: string[] = []
  const transports: FakeTransport[] = []
  const toasts: string[] = []
  const notices: string[] = []
  const asked: SessionPickerSnapshot[] = []
  const pending: string[] = []
  const gone = new Set(options.gone ?? [])
  const answers = [...(options.answers ?? [0])]
  const picker = createSessionPickerState()
  const cardoCandidates = options.candidates ?? [MENTIONED, ON_BRANCH]
  const app = createAgentDispatch({
    demo: false,
    agent: () => riff.agent,
    agentThreads,
    source: () => source,
    files: () => parseDiff(TWO_FILES),
    reload: () => agentThreads.load(),
    render: () => {
      const row = agentThreads.threads()[0]
      if (row?.state === "queued" && row.summary) pending.push(row.summary)
    },
    afterPush: () => {},
    notify: (message, type) => void notices.push(`${type}: ${message}`),
    sessionTitle: async (session) => cardoCandidates.find((c) => c.sessionID === session.sessionID)?.title ?? null,
    link: {
      retryMs: 60_000,
      connect: async (session: CardoSession) => {
        if (options.offline) return null
        if (gone.has(session.sessionID)) return "gone"
        log.push(`link ${session.sessionID}`)
        const transport = createFakeTransport([session.sessionID])
        transports.push(transport)
        return transport
      },
    },
    start: {
      pr: () => (options.local ? null : PR),
      local: async () => (options.local ? { directory: options.local, title: "owner/repo@feat/greet" } : null),
      pick: (request, found) => {
        const chosen = picker.ask(request, found)
        void found.then(() => {
          asked.push(picker.snapshot()!)
          const answer = answers.shift() ?? "esc"
          if (answer === "esc") return picker.cancel()
          const rows = (picker.snapshot()!.candidates?.length ?? 0) + 1
          picker.move(answer === "new" ? rows - 1 : answer)
          picker.pick()
        })
        return chosen
      },
      candidates: {
        cardo: async () => ({ candidates: cardoCandidates, checkouts: options.checkouts ?? [] }),
        info: async (sessionID) => {
          const found = cardoCandidates.find((c) => c.sessionID === sessionID)
          return found && !gone.has(sessionID) ? { ...found, updated: 2_000 } : null
        },
        inDirectory: async (directory) => [{ ...candidate("ses_here", directory, ["directory"], "Here"), updated: 3_000 }],
      },
      toast: (message) => void toasts.push(message),
      starter: {
        findClone: async () => (options.clone === undefined ? "/src/repo" : options.clone),
        exec: async (argv, cwd) => {
          log.push(`${argv.join(" ")} @ ${cwd}`)
          return { code: 0, stdout: argv[2] === "root" ? "/src/repo\n" : "", stderr: "" }
        },
        exists: (path) => (options.existing ?? []).includes(path),
        createSession: async (directory) => {
          log.push(`session ${directory}`)
          return { sessionID: "ses_new", directory, service: SERVICE }
        },
      },
      window: {
        insideTmux: () => options.tmux ?? true,
        callerWindow: async () => "@3",
        tmux: async (args) => {
          log.push(`tmux ${args.join(" ")}`)
          return null
        },
      },
    },
  })
  const send = (text: string) => sendAgentMessage({ source, agentThreads, dispatch: app.dispatch }, { kind: "new", anchor }, text)
  return { app, agentThreads, riff, log, transports, toasts, notices, asked, pending, send, gone, source }
}

test("the first /opencode asks: every session cardo lists, read back from opencode, best first, and New session", async () => {
  const { asked, send } = setup({ answers: ["esc"] })
  await send("/opencode fix the greeting")
  expect(asked).toHaveLength(1)
  expect(asked[0]!.title).toBe("opencode session for #7")
  expect(asked[0]!.newLabel).toBe("in a jj workspace at the PR's head")
  expect(asked[0]!.candidates).toEqual([
    { ...MENTIONED, updated: 2_000 },
    { ...ON_BRANCH, updated: 2_000 },
  ])
})

test("a session opencode no longer has is not offered", async () => {
  const { asked, send } = setup({ answers: ["esc"], gone: ["ses_main"] })
  await send("/opencode fix it")
  expect(asked[0]!.candidates!.map((c) => c.sessionID)).toEqual(["ses_ws"])
})

test("a picked session is linked, handed the thread and kept for the key; the next /opencode asks nothing", async () => {
  const { agentThreads, riff, log, transports, asked, send } = setup({ answers: [1] })
  const thread = (await send("/opencode fix the greeting"))!
  expect(log).toEqual(["link ses_ws"])
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(transports[0]!.sent[0]).toEqual({
    threadId: thread.id,
    prompt: [
      `riff thread ${thread.id} · owner/repo#7 · src/greet.ts:2`,
      "https://github.com/owner/repo/pull/7",
      ...terseRules(thread),
      "",
      "you: fix the greeting",
    ].join("\n"),
  })
  expect(riff.asked).toHaveLength(0)
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws", directory: ON_BRANCH.directory })

  await send("/opencode and the farewell")
  expect(asked).toHaveLength(1)
  expect(transports[0]!.sent).toHaveLength(2)
})

test("on load the kept choice is linked again without asking; a gone one is forgotten and the next /opencode asks", async () => {
  await saveOpencodeLink(SOURCE, ON_BRANCH)
  const kept = setup()
  await kept.app.relink()
  expect(kept.agentThreads.linkedSession()).toBe("ses_ws")
  await kept.send("/opencode fix it")
  expect(kept.asked).toHaveLength(0)
  kept.app.close()

  const gone = setup({ gone: ["ses_ws"], answers: [0] })
  await gone.app.relink()
  expect(gone.agentThreads.linkedSession()).toBeNull()
  expect(await loadOpencodeLink(SOURCE)).toBeNull()
  await gone.send("/opencode fix it")
  expect(gone.asked).toHaveLength(1)
  expect(gone.agentThreads.linkedSession()).toBe("ses_main")
})

test("a file riff wrote while it still linked on its own is no choice: the first /opencode asks", async () => {
  const { app, agentThreads, asked, send } = setup({ answers: ["esc"] })
  const { mkdir, writeFile } = await import("fs/promises")
  const dir = join(process.env.HOME!, ".riff", "gh-owner-repo-7")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "opencode.json"), JSON.stringify({ ...MENTIONED, seenAt: "2026-12-15T08:30:58.790Z" }))
  await app.relink()
  expect(agentThreads.linkedSession()).toBeNull()
  await send("/opencode fix it")
  expect(asked).toHaveLength(1)
})

test("the chosen session gone by the time of a send: asked again, and the new choice gets the message", async () => {
  const { agentThreads, transports, asked, send, gone } = setup({ answers: [0, 0] })
  await send("/opencode one")
  expect(agentThreads.linkedSession()).toBe("ses_main")
  transports[0]!.sessions.delete("ses_main")
  gone.add("ses_main")
  const thread = (await send("/opencode two"))!
  expect(asked).toHaveLength(2)
  expect(asked[1]!.candidates!.map((c) => c.sessionID)).toEqual(["ses_ws"])
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(transports[1]!.sent.map((s) => s.threadId)).toEqual([thread.id])
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
})

test("Esc: nothing is linked or kept, and riff's agent answers the message as typed", async () => {
  const { agentThreads, riff, log, send } = setup({ answers: ["esc"] })
  const thread = (await send("/opencode fix it"))!
  expect(log).toEqual([])
  expect(agentThreads.linkedSession()).toBeNull()
  expect(await loadOpencodeLink(SOURCE)).toBeNull()
  expect(riff.asked).toHaveLength(1)
  expect(riff.asked[0]).toContain("/opencode fix it")
  expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("idle")
})

test("New session on a PR no checkout has: a workspace at its head, a session in it, linked, kept, handed the thread, opened left of riff", async () => {
  const { agentThreads, riff, log, transports, toasts, pending, send } = setup({ answers: ["new"] })
  const thread = (await send("/opencode fix the greeting"))!
  expect(log).toEqual([
    "jj workspace root --name default --ignore-working-copy @ /src/repo",
    "jj git fetch @ /src/repo",
    'jj workspace list --ignore-working-copy -T name ++ "\\t" ++ root ++ "\\n" @ /src/repo',
    `jj workspace add --name repo-pr-7 -r remote_bookmarks(exact:"feat/greet", exact:"origin") ${WORKSPACE} @ /src/repo`,
    `session ${WORKSPACE}`,
    "link ses_new",
    `tmux new-window -b -t @3 -c ${WORKSPACE} opencode --session ses_new ${WORKSPACE}`,
  ])
  expect(agentThreads.linkedSession()).toBe("ses_new")
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_new", directory: WORKSPACE })
  expect(transports[0]!.sent[0]!.threadId).toBe(thread.id)
  expect(riff.asked).toHaveLength(0)
  expect(pending).toEqual([
    "starting a session: finding the clone",
    "starting a session: fetching in /src/repo",
    `starting a session: adding workspace ${WORKSPACE}`,
    "starting a session: starting the session",
    "starting a session: linking it to the PR",
  ])
  expect(toasts).toEqual(["opencode session started for #7; opened beside riff"])
  await eventually(async () => expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("queued"))
})

test("New session on a PR a checkout has: the session starts in that checkout, no workspace", async () => {
  const checkout = "/src/agents/feat-greet"
  const { asked, log, toasts, send } = setup({ answers: ["new"], checkouts: [checkout] })
  await send("/opencode fix it")
  expect(asked[0]!.newLabel).toBe(`in the PR's checkout ${checkout}`)
  expect(log).toEqual([`session ${checkout}`, "link ses_new", `tmux new-window -b -t @3 -c ${checkout} opencode --session ses_new ${checkout}`])
  expect(toasts).toEqual([`opencode session started in ${checkout}; opened beside riff`])
})

test("an existing workspace for the PR is reused, not added again", async () => {
  const { log, toasts, send } = setup({ answers: ["new"], existing: [WORKSPACE] })
  await send("/opencode fix it")
  expect(log.filter((line) => line.startsWith("jj workspace add"))).toEqual([])
  expect(log).toContain(`session ${WORKSPACE}`)
  expect(toasts[0]).toContain("existing workspace")
})

test("New session without a clone: a toast says so, and riff's agent answers", async () => {
  const { agentThreads, riff, log, toasts, send } = setup({ answers: ["new"], clone: null })
  await send("/opencode fix it")
  expect(log).toEqual([])
  expect(toasts).toEqual(["No local clone of owner/repo found; riff's agent answers"])
  expect(riff.asked).toHaveLength(1)
  expect(agentThreads.threads()[0]!.state).toBe("idle")
})

test("outside tmux the toast says how to open the session", async () => {
  const { log, toasts, send } = setup({ answers: ["new"], tmux: false })
  await send("/opencode fix it")
  expect(log.some((line) => line.startsWith("tmux"))).toBe(false)
  expect(toasts).toEqual([`opencode session started for #7; open it with: opencode --session ses_new ${WORKSPACE}`])
})

test("local changes: the checkout's sessions are offered, and New session starts one in the checkout itself", async () => {
  const checkout = "/src/repo-feat"
  const { agentThreads, riff, asked, log, transports, toasts, send } = setup({ local: checkout, answers: ["new"] })
  const thread = (await send("/opencode fix the greeting"))!
  expect(asked[0]!.title).toBe("opencode session for owner/repo@feat/greet")
  expect(asked[0]!.newLabel).toBe(`in ${checkout}`)
  expect(asked[0]!.candidates!.map((c) => [c.sessionID, c.reasons])).toEqual([["ses_here", ["directory"]]])
  expect(log).toEqual([`session ${checkout}`, "link ses_new", `tmux new-window -b -t @3 -c ${checkout} opencode --session ses_new ${checkout}`])
  expect(agentThreads.linkedSession()).toBe("ses_new")
  expect(transports[0]!.sent[0]!.prompt).toStartWith(`riff thread ${thread.id} · owner/repo@feat/greet · src/greet.ts:2\n`)
  expect(riff.asked).toHaveLength(0)
  expect(toasts).toEqual([`opencode session started in ${checkout}; opened beside riff`])
  await eventually(async () => expect((await loadAgentThread("local", thread.id))!.state).toBe("queued"))
})

test("local changes: picking the checkout's session links it", async () => {
  const { agentThreads, log, send } = setup({ local: "/src/repo-feat", answers: [0] })
  const thread = (await send("/opencode fix it"))!
  expect(log).toEqual(["link ses_here"])
  expect(agentThreads.linkedSession()).toBe("ses_here")
  await eventually(async () => expect((await loadAgentThread("local", thread.id))!.state).toBe("queued"))
})

test("the linked session's title is looked up for the panel's header, and dropped with the link", async () => {
  await saveOpencodeLink(SOURCE, ON_BRANCH)
  const { app, agentThreads } = setup()
  await app.relink()
  await eventually(() => expect(agentThreads.linkedTitle()).toBe("Works on it"))
  agentThreads.setLinkedSession("ses_other")
  expect(agentThreads.linkedTitle()).toBeNull()
  // A lookup that comes back for a session no longer linked is not kept.
  agentThreads.setLinkedTitle("ses_ws", "stale")
  expect(agentThreads.linkedTitle()).toBeNull()
  app.close()
})

test("Change opencode session: the same picker with no message; a pick replaces the kept choice, Esc keeps it", async () => {
  const { app, agentThreads, asked, toasts, riff } = setup({ answers: [0, 1, "esc"] })
  await app.changeSession()
  expect(agentThreads.linkedSession()).toBe("ses_main")
  await app.changeSession()
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
  expect(toasts).toEqual(["/opencode now goes to Talked about it", "/opencode now goes to Works on it"])
  await app.changeSession()
  expect(asked).toHaveLength(3)
  expect(asked.map((a) => a.currentId)).toEqual([null, "ses_main", "ses_ws"])
  // The picker opens on the session linked now.
  expect(asked[2]!.selectedIndex).toBe(1)
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
  expect(riff.asked).toHaveLength(0)
})

test("a send while the linked session's server does not answer: not sent, the thread says so, the link and its choice stay", async () => {
  const { agentThreads, transports, asked, riff, send } = setup({ answers: [1] })
  await send("/opencode one")
  transports[0]!.unreachable = true
  const thread = (await send("/opencode two"))!
  expect(asked).toHaveLength(1)
  expect(transports[0]!.sent).toHaveLength(1)
  expect(riff.asked).toHaveLength(0)
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
  const stored = (await loadAgentThread(SOURCE, thread.id))!
  expect(stored.state).toBe("failed")
  expect(stored.summary).toBe("opencode unreachable: not sent; R sends it again")
})

test("on load with no server to try, the kept choice stays linked and nothing asks", async () => {
  await saveOpencodeLink(SOURCE, ON_BRANCH)
  const { app, agentThreads, asked, notices, send } = setup({ offline: true })
  await app.relink()
  expect(agentThreads.linkedSession()).toBe("ses_ws")
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
  expect(notices).toEqual(["error: opencode unreachable; the session stays linked, retrying"])
  const thread = (await send("/opencode fix it"))!
  expect(asked).toHaveLength(0)
  expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("failed")
  app.close()
})
