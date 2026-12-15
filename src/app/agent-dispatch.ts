/**
 * Who answers in the agent threads (spec 121), as app.ts wires it: riff's
 * agent for a message that invites no one, the review's opencode session
 * for one that invites it while a session is linked, and while none is, one
 * riff starts for it once the reader says yes: for a PR in a workspace at
 * its head, for local changes in the checkout itself. The answerer and the
 * transport belong to one review, so a switch to another starts over.
 */

import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { followOpencodeEvents } from "../features/agent-threads/events"
import { createOpencodeInviter } from "../features/agent-threads/invite"
import { createOpencodeLink, type OpencodeLinkDeps } from "../features/agent-threads/link"
import { createThreadAnswerer, type ThreadAnswerer, type ThreadStore } from "../features/agent-threads/riff-answer"
import { liveStarterDeps, startPrSession, type PrHead, type SessionStarterDeps, type StartOutcome } from "../features/agent-threads/start-session"
import { runTmux, shellQuote, tmuxCallerWindow, tmuxWindowLeftArgs } from "../cli/open"
import { threadFiles, type StoredAgentThread } from "../storage/agent-threads"
import type { ToastType } from "../components/notification-model"
import type { AgentThreadsState } from "../features/agent-threads/state"
import type { Agent } from "../providers/agent/agent"
import type { DiffFile } from "../utils/diff-parser"

export interface AgentDispatchDeps {
  demo: boolean
  /** riff's agent for one thread: `reviewAgent(deps, DEMO_THREAD_REPLY)`. */
  agent: () => Agent
  agentThreads: Pick<AgentThreadsState, "setLinkedSession" | "threads" | "setStreaming" | "upsert">
  source: () => string
  /** The PR's url, or null for a review that is no PR. */
  prUrl: () => string | null
  /** A local review's checkout, whose opencode session it links; null for a PR or a review without agent threads. */
  directory?: () => Promise<string | null>
  files: () => readonly DiffFile[]
  /** A thread file riff wrote changed; the watcher skips riff's own writes. Settles once the threads are loaded again. */
  reload: () => void | Promise<void>
  /** riff's answer streamed on: the panel draws it as it comes. */
  render: () => void
  /** The session pushed. */
  afterPush: () => void
  /** The session lookup and connection, for tests and the smoke test. */
  link?: Pick<OpencodeLinkDeps, "lookup" | "lookupDirectory" | "connect" | "save">
  /** Starting a session for `/opencode` while none is linked; without it riff's agent answers such a message. */
  start?: AgentStartDeps
  /** Where a failed start is written; the thread files by default. */
  store?: ThreadStore
}

export interface AgentStartDeps {
  /** The PR the review is on, or null off one. */
  pr: () => PrHead | null
  /** Off a PR: the checkout a session starts in, and what to call it; null where none may start. */
  local?: () => Promise<LocalHead | null>
  /** The confirmation dialog, settled by the reader's y or n. */
  confirm: (title: string, message: string, details: string) => Promise<boolean>
  toast: (message: string, type: ToastType) => void
  /** The clone lookup, jj, and opencode's server; the live ones by default. */
  starter?: Omit<SessionStarterDeps, "progress">
  /** tmux, for the window the session opens in; riff's own pane's window by default. */
  window?: SessionWindowDeps
}

export interface LocalHead {
  directory: string
  title: string
}

export interface SessionWindowDeps {
  insideTmux: () => boolean
  callerWindow: () => Promise<string | null>
  /** Resolves to an error message, or null on success. */
  tmux: (args: string[]) => Promise<string | null>
}

const liveWindow: SessionWindowDeps = {
  insideTmux: () => Boolean(process.env.TMUX),
  callerWindow: tmuxCallerWindow,
  tmux: runTmux,
}

/** The TUI on the background service, on the session riff started; opencode has no separate attach. */
export function attachArgv(sessionID: string, directory: string): string[] {
  return ["opencode", "--session", sessionID, directory]
}

export type AgentDispatch = ReturnType<typeof createAgentDispatch>

export function createAgentDispatch(deps: AgentDispatchDeps) {
  let answerer: { source: string; answerer: ThreadAnswerer } | null = null

  function answererFor(source: string): ThreadAnswerer {
    if (answerer?.source === source) return answerer.answerer
    answerer?.answerer.close()
    answerer = {
      source,
      answerer: createThreadAnswerer({
        agent: deps.agent(),
        source,
        files: deps.files,
        saved: deps.reload,
        streamed: (threadId, text) => {
          deps.agentThreads.setStreaming(threadId, text)
          deps.render()
        },
      }),
    }
    return answerer.answerer
  }

  const link = createOpencodeLink({
    ...deps.link,
    setLinkedSession: deps.agentThreads.setLinkedSession,
    threads: deps.agentThreads.threads,
    follow: (transport) =>
      followOpencodeEvents(transport, { source: deps.source(), saved: deps.reload, pushed: deps.afterPush }),
  })

  const toRiff = (thread: Parameters<AgentThreadDispatch["toRiff"]>[0]) => {
    // Not awaited: the answer streams in while the reviewer goes on.
    void answererFor(deps.source()).answer(thread)
  }

  const dispatch: AgentThreadDispatch = {
    toRiff,
    async toOpencode(thread) {
      const inviter = createOpencodeInviter({
        transport: link.transport,
        source: deps.source(),
        saved: deps.reload,
      })
      // The session went away between the route and the send: riff's agent answers rather than no one.
      if (!(await inviter.invite(thread))) toRiff(thread)
    },
    // A reaction is opencode's alone: with the session gone, it is only shown.
    async reactToOpencode(thread, index, content) {
      await createOpencodeInviter({ transport: link.transport, source: deps.source(), saved: deps.reload }).react(thread, index, content)
    },
  }

  const store = deps.store ?? threadFiles()

  /** The session riff started, in a window just left of riff's; outside tmux the reader is told how to open it. */
  async function showSession(window: SessionWindowDeps, started: Extract<StartOutcome, { kind: "started" }>): Promise<string> {
    const argv = attachArgv(started.session.sessionID, started.directory)
    if (!window.insideTmux()) return `open it with: ${argv.map(shellQuote).join(" ")}`
    const failure = await window.tmux(tmuxWindowLeftArgs(started.directory, await window.callerWindow(), argv))
    return failure ? `no tmux window (${failure}); open it with: ${argv.map(shellQuote).join(" ")}` : "opened beside riff"
  }

  async function startLocal(start: AgentStartDeps, local: LocalHead, thread: StoredAgentThread) {
    const yes = await start.confirm(
      "Start opencode",
      `Start an opencode session in ${local.directory}?`,
      "In this checkout, with this message as its first prompt; n hands it to riff's agent."
    )
    if (!yes) return toRiff(thread)
    const source = deps.source()
    deps.agentThreads.upsert({ ...thread, state: "queued", summary: "starting a session" })
    deps.render()
    const fail = async (reason: string) => {
      const summary = `could not start a session: ${reason}`
      deps.agentThreads.upsert({ ...thread, state: "failed", summary })
      deps.render()
      await store.patchThread(source, thread.id, { state: "failed", summary }).catch(() => {})
      await deps.reload()
    }
    const create = (start.starter ?? liveStarterDeps).createSession
    const session = await create(local.directory, local.title).then(
      (created) => ({ created }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })
    )
    if ("error" in session) return fail(`starting the session failed: ${session.error}`)
    if (!(await link.adopt(source, session.created))) return fail("the session started but its server cannot be reached")
    await createOpencodeInviter({ transport: link.transport, source, saved: deps.reload, store }).invite(thread)
    const shown = await showSession(start.window ?? liveWindow, { kind: "started", session: session.created, directory: local.directory, reused: true })
    start.toast(`opencode session started in ${local.directory}; ${shown}`, "success")
  }

  async function startOpencode(start: AgentStartDeps, thread: StoredAgentThread) {
    const pr = start.pr()
    if (deps.demo) return toRiff(thread)
    if (!pr) {
      const local = await start.local?.()
      return local ? startLocal(start, local, thread) : toRiff(thread)
    }
    const yes = await start.confirm(
      "Start opencode",
      `Start an opencode session for #${pr.number}?`,
      "In a jj workspace at the PR's head, with this message as its first prompt; n hands it to riff's agent."
    )
    if (!yes) return toRiff(thread)

    const source = deps.source()
    const progress = (step: string) => {
      // Shown, never stored: a riff that quits mid-start leaves no thread queued for nothing.
      deps.agentThreads.upsert({ ...thread, state: "queued", summary: `starting a session: ${step}` })
      deps.render()
    }
    const fail = async (reason: string) => {
      const summary = `could not start a session: ${reason}`
      deps.agentThreads.upsert({ ...thread, state: "failed", summary })
      deps.render()
      await store.patchThread(source, thread.id, { state: "failed", summary }).catch(() => {})
      await deps.reload()
    }

    const outcome = await startPrSession(pr, { ...(start.starter ?? liveStarterDeps), progress })
    if (outcome.kind === "no-clone") {
      deps.agentThreads.upsert(thread)
      start.toast(`No local clone of ${pr.owner}/${pr.repo} found; riff's agent answers`, "info")
      return toRiff(thread)
    }
    if (outcome.kind === "failed") return fail(outcome.reason)

    progress("linking it to the PR")
    if (!(await link.adopt(source, outcome.session))) return fail("the session started but its server cannot be reached")
    await createOpencodeInviter({ transport: link.transport, source, saved: deps.reload, store }).invite(thread, pr.url)
    const shown = await showSession(start.window ?? liveWindow, outcome)
    start.toast(`opencode session ${outcome.reused ? "started in the existing workspace" : "started"} for #${pr.number}; ${shown}`, "success")
  }

  if (deps.start) {
    const start = deps.start
    dispatch.startOpencode = (thread) => startOpencode(start, thread)
  }

  return {
    dispatch,
    /** On load and refresh, never on a timer. `--demo` promises no network, so it never links. */
    async relink(): Promise<void> {
      if (deps.demo) return
      const source = deps.source()
      const url = deps.prUrl()
      const directory = url ? null : await deps.directory?.().catch(() => null)
      return link.relink(source, url ?? (directory ? { directory } : null))
    },
    /** On quit, and before another review, whose threads have answerers and a session of their own. */
    close() {
      answerer?.answerer.close()
      answerer = null
      link.close()
    },
  }
}
