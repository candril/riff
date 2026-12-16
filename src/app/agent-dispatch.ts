/**
 * Who answers in the agent threads (spec 121), as app.ts wires it: riff's
 * agent for a message that invites no one, the opencode session chosen for
 * the review key for one that invites it, and while none is chosen, the one
 * the reader picks then: a session that qualifies, or a new one, for a PR in
 * its checkout or a workspace at its head, for local changes in the
 * checkout itself. The answerer and the transport belong to one review, so
 * a switch to another starts over.
 */

import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { followOpencodeEvents } from "../features/agent-threads/events"
import { createOpencodeInviter } from "../features/agent-threads/invite"
import { createOpencodeLink, type OpencodeLinkDeps } from "../features/agent-threads/link"
import { createThreadAnswerer, type ThreadAnswerer, type ThreadStore } from "../features/agent-threads/riff-answer"
import { gatherCandidates, type CandidateDeps, type CandidateTarget } from "../features/agent-threads/session-candidates"
import type { SessionChoice, SessionPickerFound, SessionPickerRequest } from "../features/agent-threads/session-picker-state"
import { shortenHome } from "../components/session-picker-model"
import type { CardoSession } from "../providers/opencode/cardo"
import { sessionInfo, type SessionProbe } from "../providers/opencode/transport-server"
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
  agentThreads: Pick<AgentThreadsState, "setLinkedSession" | "linkedSession" | "setLinkedTitle" | "threads" | "setStreaming" | "upsert">
  source: () => string
  files: () => readonly DiffFile[]
  /** A thread file riff wrote changed; the watcher skips riff's own writes. Settles once the threads are loaded again. */
  reload: () => void | Promise<void>
  /** riff's answer streamed on: the panel draws it as it comes. */
  render: () => void
  /** The session pushed. */
  afterPush: () => void
  /** A thread's result arrived: what opencode did may have changed the diff. */
  resulted?: () => void
  /** The linked session's title, for the agent panel's header; opencode's server by default, none with a faked `link`. */
  sessionTitle?: (session: CardoSession) => Promise<string | null>
  /** The stored choice and the connection, for tests and the smoke test. */
  link?: Pick<OpencodeLinkDeps, "load" | "connect" | "save" | "clear" | "retryMs">
  /** Says when the linked session's server stops or starts answering. */
  notify?: (message: string, type: ToastType) => void
  /** Choosing a session for `/opencode` while none is; without it riff's agent answers such a message. */
  start?: AgentStartDeps
  /** Where a failed start is written; the thread files by default. */
  store?: ThreadStore
}

export interface AgentStartDeps {
  /** The PR the review is on, or null off one. */
  pr: () => PrHead | null
  /** Off a PR: the checkout a session starts in, and what to call it; null where none may start. */
  local?: () => Promise<LocalHead | null>
  /** The session picker, settled by the reader's choice, or null on Esc. */
  pick: (request: SessionPickerRequest, found: Promise<SessionPickerFound>) => Promise<SessionChoice | null>
  /** Where the picker's sessions come from; cardo and opencode's server by default. */
  candidates?: CandidateDeps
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

  // A faked link has no real server behind it, so asking one for the title is the live wiring's alone.
  const sessionTitle =
    deps.sessionTitle ??
    (deps.link
      ? async () => null
      : (session: CardoSession) => sessionInfo(session.sessionID, { urls: [session.service] }).then((info) => info?.title || null))

  // Looked up again on every link, as on a refresh: opencode renames a session after its first turns.
  function setLinkedSession(sessionId: string | null, session?: CardoSession) {
    deps.agentThreads.setLinkedSession(sessionId)
    if (!sessionId || !session) return
    void sessionTitle(session)
      .catch(() => null)
      .then((title) => {
        if (!title || deps.agentThreads.linkedSession() !== sessionId) return
        deps.agentThreads.setLinkedTitle(sessionId, title)
        deps.render()
      })
  }

  const link = createOpencodeLink({
    ...deps.link,
    setLinkedSession,
    threads: deps.agentThreads.threads,
    follow: (transport) => {
      const stopFollowing = followOpencodeEvents(transport, { source: deps.source(), saved: deps.reload, pushed: deps.afterPush })
      const stopResults = transport.on((event) => {
        if (event.kind === "result") deps.resulted?.()
      })
      return () => {
        stopFollowing()
        stopResults()
      }
    },
    warn: (message) => deps.notify?.(message, "error"),
    reachability: (reachable) =>
      deps.notify?.(reachable ? "opencode reachable again" : "opencode unreachable; the session stays linked, retrying", reachable ? "success" : "error"),
  })

  const toRiff = (thread: Parameters<AgentThreadDispatch["toRiff"]>[0]) => {
    // Not awaited: the answer streams in while the reviewer goes on.
    void answererFor(deps.source()).answer(thread)
  }

  const dispatch: AgentThreadDispatch = {
    toRiff,
    toOpencode: () => {},
    // A reaction is opencode's alone: with the session gone, it is only shown.
    async reactToOpencode(thread, index, content) {
      await createOpencodeInviter({ transport: link.transport, source: deps.source(), saved: deps.reload }).react(thread, index, content)
    },
    async stopOpencode(thread) {
      const transport = link.transport()
      if (!transport) return false
      await transport.interrupt(thread.id)
      return true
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

  /** What a choice works on: the thread waiting for an answer, or none when the palette asked. */
  interface Asking {
    start: AgentStartDeps
    source: string
    thread: StoredAgentThread | null
    pr: PrHead | null
  }

  function progressOf({ thread }: Asking) {
    return (step: string) => {
      if (!thread) return
      // Shown, never stored: a riff that quits mid-start leaves no thread queued for nothing.
      deps.agentThreads.upsert({ ...thread, state: "queued", summary: step })
      deps.render()
    }
  }

  async function failOf(asking: Asking, reason: string) {
    const { thread, source, start } = asking
    if (!thread) {
      start.toast(reason, "error")
      return
    }
    const summary = reason
    deps.agentThreads.upsert({ ...thread, state: "failed", summary })
    deps.render()
    await store.patchThread(source, thread.id, { state: "failed", summary }).catch(() => {})
    await deps.reload()
  }

  /** The chosen or started session linked and kept for the key, then handed the waiting thread. */
  async function handOver(asking: Asking, session: CardoSession): Promise<boolean> {
    if (!(await link.choose(asking.source, session))) {
      await failOf(asking, asking.thread ? "could not link the session: no opencode server has it" : "No opencode server has the session")
      return false
    }
    if (asking.thread) {
      await createOpencodeInviter({ transport: link.transport, source: asking.source, saved: deps.reload, store }).invite(asking.thread, asking.pr?.url)
    }
    return true
  }

  /** A new session in `directory`: the local checkout, or a checkout of the PR already there. */
  async function startIn(asking: Asking, directory: string, title: string) {
    progressOf(asking)("starting a session")
    const create = (asking.start.starter ?? liveStarterDeps).createSession
    const session = await create(directory, title).then(
      (created) => ({ created }),
      (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })
    )
    if ("error" in session) return failOf(asking, `could not start a session: ${session.error}`)
    if (!(await handOver(asking, session.created))) return
    const shown = await showSession(asking.start.window ?? liveWindow, { kind: "started", session: session.created, directory, reused: true })
    asking.start.toast(`opencode session started in ${directory}; ${shown}`, "success")
  }

  /** A new session for a PR no checkout has: a jj workspace at its head beside the clone. */
  async function startAtHead(asking: Asking, pr: PrHead) {
    const progress = progressOf(asking)
    const outcome = await startPrSession(pr, { ...(asking.start.starter ?? liveStarterDeps), progress: (step) => progress(`starting a session: ${step}`) })
    if (outcome.kind === "no-clone") {
      if (asking.thread) deps.agentThreads.upsert(asking.thread)
      asking.start.toast(`No local clone of ${pr.owner}/${pr.repo} found${asking.thread ? "; riff's agent answers" : ""}`, "info")
      if (asking.thread) toRiff(asking.thread)
      return
    }
    if (outcome.kind === "failed") return failOf(asking, `could not start a session: ${outcome.reason}`)
    progress("starting a session: linking it to the PR")
    if (!(await handOver(asking, outcome.session))) return
    const shown = await showSession(asking.start.window ?? liveWindow, outcome)
    asking.start.toast(`opencode session ${outcome.reused ? "started in the existing workspace" : "started"} for #${pr.number}; ${shown}`, "success")
  }

  const newLabelFor = (pr: PrHead | null, checkouts: readonly string[], local: LocalHead | null) =>
    !pr && local
      ? `in ${shortenHome(local.directory)}`
      : checkouts[0]
        ? `in the PR's checkout ${shortenHome(checkouts[0])}`
        : "in a jj workspace at the PR's head"

  /**
   * Which session `/opencode` goes to for the review key: the picker lists
   * every session that qualifies and "New session". The choice is kept; Esc
   * hands a waiting thread to riff's agent and leaves the link as it was.
   */
  async function choose(start: AgentStartDeps, thread: StoredAgentThread | null): Promise<void> {
    const source = deps.source()
    const pr = start.pr()
    const local = pr ? null : ((await start.local?.().catch(() => null)) ?? null)
    if (deps.demo || (!pr && !local)) {
      if (thread) toRiff(thread)
      return
    }
    const target: CandidateTarget = pr ? { prUrl: pr.url, pr } : { directory: local!.directory }
    const gathered = gatherCandidates(target, start.candidates)
    const choice = await start.pick(
      {
        title: pr ? `opencode session for #${pr.number}` : `opencode session for ${local!.title}`,
        newLabel: newLabelFor(pr, [], local),
        currentId: link.sessionID(),
      },
      gathered.then(({ candidates, checkouts }) => ({ candidates, newLabel: newLabelFor(pr, checkouts, local) }))
    )
    // Another review opened meanwhile: the choice was for the one that is gone.
    if (deps.source() !== source) return
    if (!choice) {
      if (thread) toRiff(thread)
      return
    }
    const asking: Asking = { start, source, thread, pr }
    if (choice.kind === "session") {
      progressOf(asking)("linking the session")
      if ((await handOver(asking, choice.session)) && !thread) {
        start.toast(`/opencode now goes to ${choice.session.title || choice.session.sessionID}`, "success")
      }
      return
    }
    if (!pr) return startIn(asking, local!.directory, local!.title)
    const { checkouts } = await gathered
    return checkouts[0] ? startIn(asking, checkouts[0], `#${pr.number} ${pr.title}`) : startAtHead(asking, pr)
  }

  /** What the linked session's server says of it; no transport yet is a server not reached yet. */
  async function probeLinked(sessionID: string): Promise<SessionProbe> {
    const transport = link.transport()
    if (!transport) return "unreachable"
    if (transport.probe) return transport.probe(sessionID).catch((): SessionProbe => "unreachable")
    return transport.exists(sessionID).then(
      (exists): SessionProbe => (exists ? "exists" : "gone"),
      (): SessionProbe => "unreachable"
    )
  }

  /** Not sent, and the thread says so; the link stays, and R sends it again once the server answers. */
  async function unreachable(source: string, thread: StoredAgentThread) {
    const summary = "opencode unreachable: not sent; R sends it again"
    deps.agentThreads.upsert({ ...thread, state: "failed", summary })
    deps.render()
    await store.patchThread(source, thread.id, { state: "failed", summary }).catch(() => {})
    await deps.reload()
  }

  dispatch.toOpencode = async (thread) => {
    const source = deps.source()
    const sessionID = link.sessionID()
    const probed = sessionID === null ? "gone" : await probeLinked(sessionID)
    if (deps.source() !== source) return
    if (probed === "unreachable") return unreachable(source, thread)
    // None chosen, or the server says the chosen one is gone or archived: asked again, as on a first /opencode.
    if (probed === "gone") {
      await link.forget(source)
      return deps.start ? choose(deps.start, thread) : toRiff(thread)
    }
    const inviter = createOpencodeInviter({ transport: link.transport, source, saved: deps.reload })
    // The session went away between the check and the send: riff's agent answers rather than no one.
    if (!(await inviter.invite(thread))) toRiff(thread)
  }

  if (deps.start) {
    const start = deps.start
    dispatch.chooseOpencode = (thread) => choose(start, thread)
  }

  return {
    dispatch,
    /** On load and refresh: the session chosen for the review key, connected again. `--demo` promises no network, so it never links. */
    async relink(): Promise<void> {
      if (deps.demo) return
      return link.restore(deps.source())
    },
    /** Once the review's threads are read: those waiting on opencode, followed if the link came up before them. */
    followWaiting(): void {
      link.followWaiting()
    },
    /** The palette's Change opencode session: the same picker, with no message waiting. */
    async changeSession(): Promise<void> {
      if (deps.start) await choose(deps.start, null)
    },
    /** On quit, and before another review, whose threads have answerers and a session of their own. */
    close() {
      answerer?.answerer.close()
      answerer = null
      link.close()
    },
  }
}
