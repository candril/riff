import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { sendAgentMessage } from "../features/agent-threads/compose"
import type { PrHead } from "../features/agent-threads/start-session"
import { createAgentThreadsState } from "../features/agent-threads/state"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession } from "../providers/opencode/cardo"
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

interface Options {
  yes?: boolean
  clone?: string | null
  existing?: string[]
  tmux?: boolean
  linkedBefore?: boolean
  /** Local changes keyed by their bookmark, in this checkout: no PR. */
  local?: string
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
  const questions: string[] = []
  const pending: string[] = []
  const app = createAgentDispatch({
    demo: false,
    agent: () => riff.agent,
    agentThreads,
    source: () => source,
    prUrl: () => (options.local ? null : PR.url),
    files: () => parseDiff(TWO_FILES),
    reload: () => agentThreads.load(),
    render: () => {
      const row = agentThreads.threads()[0]
      if (row?.state === "queued" && row.summary) pending.push(row.summary)
    },
    afterPush: () => {},
    link: {
      lookup: async () => null,
      connect: async (session: CardoSession) => {
        log.push(`link ${session.sessionID}`)
        const transport = createFakeTransport([session.sessionID])
        transports.push(transport)
        return transport
      },
      save: async () => {},
    },
    start: {
      pr: () => (options.local ? null : PR),
      local: async () => (options.local ? { directory: options.local, title: "owner/repo@feat/greet" } : null),
      confirm: async (_title, message) => {
        questions.push(message)
        return options.yes ?? true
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
          return { sessionID: "ses_new", directory, service: "http://127.0.0.1:4096" }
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
  return { app, agentThreads, riff, log, transports, toasts, questions, pending, send }
}

test("yes: a workspace at the PR's head, a session in it, linked at once, handed the thread, opened left of riff", async () => {
  const { agentThreads, riff, log, transports, toasts, questions, pending, send } = setup()
  const thread = (await send("/opencode fix the greeting"))!

  expect(questions).toEqual(["Start an opencode session for #7?"])
  expect(log).toEqual([
    "jj workspace root --name default @ /src/repo",
    "jj git fetch @ /src/repo",
    `jj workspace add --name repo-pr-7 -r remote_bookmarks(exact:"feat/greet", exact:"origin") ${WORKSPACE} @ /src/repo`,
    `session ${WORKSPACE}`,
    "link ses_new",
    `tmux new-window -b -t @3 -c ${WORKSPACE} opencode --session ses_new ${WORKSPACE}`,
  ])
  expect(agentThreads.linkedSession()).toBe("ses_new")
  expect(transports[0]!.sent).toEqual([
    {
      threadId: thread.id,
      prompt: `riff thread ${thread.id} · owner/repo#7 · src/greet.ts:2\nhttps://github.com/owner/repo/pull/7\n\nyou: fix the greeting`,
    },
  ])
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

test("the next /opencode goes to the started session without asking again", async () => {
  const { questions, transports, send } = setup()
  await send("/opencode one")
  await send("/opencode two")
  expect(questions).toHaveLength(1)
  expect(transports[0]!.sent).toHaveLength(2)
})

test("a relink cardo has no answer for yet keeps the session riff started", async () => {
  const { app, agentThreads, send } = setup()
  await send("/opencode fix it")
  await app.relink()
  expect(agentThreads.linkedSession()).toBe("ses_new")
})

test("an existing workspace for the PR is reused, not added again", async () => {
  const { log, toasts, send } = setup({ existing: [WORKSPACE] })
  await send("/opencode fix it")
  expect(log.filter((line) => line.startsWith("jj workspace add"))).toEqual([])
  expect(log).toContain(`session ${WORKSPACE}`)
  expect(toasts[0]).toContain("existing workspace")
})

test("no: nothing runs, and riff's agent answers the message as typed", async () => {
  const { agentThreads, riff, log, send } = setup({ yes: false })
  const thread = (await send("/opencode fix it"))!
  expect(log).toEqual([])
  expect(agentThreads.linkedSession()).toBeNull()
  expect(riff.asked).toHaveLength(1)
  expect(riff.asked[0]).toContain("/opencode fix it")
  expect((await loadAgentThread(SOURCE, thread.id))!.state).toBe("idle")
})

test("no clone: a toast says so, and riff's agent answers", async () => {
  const { agentThreads, riff, log, toasts, send } = setup({ clone: null })
  await send("/opencode fix it")
  expect(log).toEqual([])
  expect(toasts).toEqual(["No local clone of owner/repo found; riff's agent answers"])
  expect(riff.asked).toHaveLength(1)
  expect(agentThreads.threads()[0]!.state).toBe("idle")
})

test("outside tmux the toast says how to open the session", async () => {
  const { log, toasts, send } = setup({ tmux: false })
  await send("/opencode fix it")
  expect(log.some((line) => line.startsWith("tmux"))).toBe(false)
  expect(toasts).toEqual([`opencode session started for #7; open it with: opencode --session ses_new ${WORKSPACE}`])
})

test("local changes: yes starts a session in the checkout itself, no workspace, linked and handed the thread", async () => {
  const checkout = "/src/repo-feat"
  const { agentThreads, riff, log, transports, toasts, questions, send } = setup({ local: checkout })
  const thread = (await send("/opencode fix the greeting"))!

  expect(questions).toEqual([`Start an opencode session in ${checkout}?`])
  expect(log).toEqual([`session ${checkout}`, "link ses_new", `tmux new-window -b -t @3 -c ${checkout} opencode --session ses_new ${checkout}`])
  expect(agentThreads.linkedSession()).toBe("ses_new")
  expect(transports[0]!.sent[0]!.prompt).toStartWith(`riff thread ${thread.id} · owner/repo@feat/greet · src/greet.ts:2\n`)
  expect(riff.asked).toHaveLength(0)
  expect(toasts).toEqual([`opencode session started in ${checkout}; opened beside riff`])
})

test("local changes: no hands the message to riff's agent and starts nothing", async () => {
  const { riff, log, send } = setup({ local: "/src/repo-feat", yes: false })
  await send("/opencode fix it")
  expect(log).toEqual([])
  expect(riff.asked).toHaveLength(1)
})
