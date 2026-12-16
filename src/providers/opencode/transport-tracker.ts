/**
 * The state machine behind the opencode transport: it reads the server's
 * events (opencode 2.4 `/api/event`) and turns what the lead session and its
 * subagents do into per-thread events. No I/O, so a recorded stream replays
 * through it as is.
 *
 * A thread is queued until the lead's turn takes riff's prompt for it, and
 * working from then on. A subagent is tied to the thread by its title naming
 * the thread, by the subagent call that starts or continues it naming the
 * thread, or by being started in the lead's answer to riff's prompt; leads
 * title subagents as they like ("Riff: remove state comment"), so the title
 * alone ties too few. A reply in the thread (`riff threads reply`) or the
 * answer's final text ends the thread done; a turn that ends with neither,
 * and no subagent, ends it failed, never queued for good.
 */
import {
  isPushCommand,
  offersPush,
  resultSummary,
  titleNamesThread,
  type OpencodeEvent,
} from "./transport"
import { STOPPED } from "../../features/agent-threads/types"

/** One frame of `/api/event`, only as far as the tracker reads it. */
export interface ServerEvent {
  type: string
  location?: { directory?: string }
  data?: Record<string, unknown>
}

/** A session as `GET /api/session` lists it. */
export interface SessionInfo {
  id: string
  parentID?: string | null
  title?: string | null
  outcome?: "succeeded" | "failed" | "interrupted" | null
  location?: { directory?: string }
  time?: { created?: number }
}

/** A part of a message as `GET /api/session/:id/message` returns it, only as far as recovery reads it. */
export interface MessagePart {
  type: string
  text?: string
  name?: string
  state?: { input?: Record<string, unknown>; metadata?: Record<string, unknown> | null; status?: string }
}

/** A message of the lead session, oldest first when handed to `recover`. */
export interface LeadMessage {
  id?: string
  type: string
  time?: { created?: number }
  metadata?: Record<string, unknown> | null
  outcome?: string
  content?: MessagePart[]
}

type Phase = "unknown" | "running" | "finished"

interface Child {
  id: string
  title: string
  directory: string
  /** The thread its title names; it stays tied to it for every run. */
  titled: string | null
  /** Threads the lead handed it for the current or next run; let go when that run ends. */
  handed: Set<string>
  /** Threads it answered itself with `riff threads reply`, which its final text is not posted to again. */
  replied: Set<string>
  phase: Phase
  lastText: { messageId: string; parts: Map<number, string> } | null
  edited: Set<string>
  pushed: boolean
  created: number | null
}

interface Pending {
  inboxId: string | null
  delivered: boolean
  /** The lead started a subagent in its answer that has not shown up yet: the thread waits for it rather than failing at the turn's end. */
  awaitingChild: boolean
}

/** What the lead says and runs in its current turn, read when the turn ends. */
interface LeadTurn {
  commands: string[]
}

/**
 * The lead's reply to one input it took: everything it says and runs from
 * the input's delivery until the next input is delivered or the turn ends.
 * opencode's messages carry no parent, so a reply is tied to riff's prompt
 * by order alone; the prompt's inbox id is the id of the user message.
 */
interface Answer {
  inboxId: string
  /** The threads riff's prompt was for. */
  threads: Set<string>
  lastText: { messageId: string; parts: Map<number, string> } | null
  startedSubagent: boolean
}

interface ToolCall {
  sessionId: string
  name: string
  command?: string
  paths: string[]
  /** A subagent call of the lead: the threads its child takes. */
  threads?: Set<string>
  child?: string
}

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch"])
const SHELL_TOOLS = new Set(["shell", "bash"])
const SUBAGENT_TOOLS = new Set(["subagent", "task"])

export const NOT_STARTED = "stopped before opencode started it"
export const NO_ANSWER = "no answer: opencode ended its turn without replying or starting a subagent"

/** A child that finished while the stream was down; its final text has to be fetched. */
export interface MissedEnd {
  childId: string
  outcome: "succeeded" | "failed" | "interrupted"
  /** Only these of the child's threads are answered by the end; all of them when left out. */
  threads?: string[]
}

/** How a thread followed after a restart stands, as `follow` is told. */
export interface FollowOptions {
  /** opencode's message is the thread's last: it was answered, whatever the stored state says. */
  answered?: boolean
  /** When riff's last prompt for it was written (ms), which the session's messages are read from. */
  since?: number
}

/** The thread ids `command` replies to with `riff threads reply <id or prefix>`, out of `threads`. */
export function repliedThreads(command: string, threads: Iterable<string>): string[] {
  const ids: string[] = []
  for (const match of command.matchAll(/\briff\s+threads\s+reply\s+(\S+)/g)) {
    const id = match[1]!.replace(/^["']|["']$/g, "")
    if (id.length < 4) continue
    for (const threadId of threads) if (threadId.startsWith(id)) ids.push(threadId)
  }
  return ids
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)

/** The words of a subagent call that may name a thread: its title and its brief. */
const callText = (input: Record<string, unknown>) => [str(input["description"]), str(input["prompt"])].filter(Boolean).join("\n")

export function createTracker(leadId: string) {
  const children = new Map<string, Child>()
  const followed = new Set<string>()
  const pending = new Map<string, Pending>()
  /** Threads followed after a restart whose state is read back from the session's messages. */
  const recovering = new Map<string, FollowOptions>()
  /** The newest child each thread was handed to, which is the one to stop. */
  const lastChild = new Map<string, string>()
  const deliveredInbox = new Set<string>()
  const tools = new Map<string, ToolCall>()
  /** Subagent calls of the lead whose child has not shown up yet, oldest first. */
  const spawning: ToolCall[] = []
  /** What each thread was last told, so a thread already working is not told again. */
  const told = new Map<string, OpencodeEvent["kind"]>()
  let leadTurn: LeadTurn = { commands: [] }
  let answer: Answer | null = null
  const answers = new Map<string, Answer>()

  function tell(events: OpencodeEvent[]): OpencodeEvent[] {
    return events.filter((event) => {
      if (!("threadId" in event)) return true
      if (event.kind === "working" && told.get(event.threadId) === "working") return false
      told.set(event.threadId, event.kind)
      return true
    })
  }

  function closeAnswer() {
    if (answer) answers.set(answer.inboxId, answer)
    answer = null
  }

  function relative(path: string, directory: string): string {
    return directory && path.startsWith(directory + "/") ? path.slice(directory.length + 1) : path
  }

  function addChild(id: string, title: string, directory: string): Child {
    const known = children.get(id)
    if (known) return known
    const child: Child = {
      id,
      title,
      directory,
      titled: null,
      handed: new Set(),
      replied: new Set(),
      phase: "unknown",
      lastText: null,
      edited: new Set(),
      pushed: false,
      created: null,
    }
    children.set(id, child)
    return child
  }

  const threadsOf = (child: Child): string[] => [...new Set([...(child.titled ? [child.titled] : []), ...child.handed])]

  /** The child's title names a followed thread: tied to it for good. */
  function bindByTitle(child: Child): OpencodeEvent[] {
    if (child.titled) return []
    const threadId = [...followed].find((id) => titleNamesThread(child.title, id))
    if (!threadId) return []
    child.titled = threadId
    return take(child, threadId)
  }

  function take(child: Child, threadId: string): OpencodeEvent[] {
    lastChild.set(threadId, child.id)
    pending.delete(threadId)
    if (child.phase === "finished") return []
    recovering.delete(threadId)
    return [{ kind: "working", threadId }]
  }

  /** The lead handed `threads` to the child, for its current or next run. */
  function hand(child: Child, threads: Iterable<string>): OpencodeEvent[] {
    const events: OpencodeEvent[] = []
    for (const threadId of threads) {
      child.handed.add(threadId)
      events.push(...take(child, threadId))
    }
    return events
  }

  function startRun(child: Child) {
    child.phase = "running"
    child.lastText = null
    child.edited = new Set()
    child.pushed = false
  }

  function finishRun(
    child: Child,
    outcome: "succeeded" | "failed" | "interrupted",
    reason: string,
    text?: string,
    editedCount?: number,
    only?: readonly string[]
  ): OpencodeEvent[] {
    child.phase = "finished"
    const threads = threadsOf(child).filter((threadId) => !only || only.includes(threadId))
    const replied = child.replied
    child.handed = new Set()
    child.replied = new Set()
    const events: OpencodeEvent[] = []
    for (const threadId of threads) {
      // Its reply in the thread already ended it done; how the run ends after that changes nothing.
      if (replied.has(threadId)) continue
      if (outcome !== "succeeded") {
        events.push({ kind: "failed", threadId, reason })
        continue
      }
      const finalText = text ?? joinText(child)
      const edited = editedCount ?? child.edited.size
      events.push(
        {
          kind: "result",
          threadId,
          text: finalText,
          summary: resultSummary(edited, child.pushed),
          offersPush: offersPush(finalText, edited, child.pushed),
        },
        { kind: "done", threadId }
      )
    }
    return events
  }

  function joinText(holder: { lastText: Child["lastText"] }): string {
    if (!holder.lastText) return ""
    return [...holder.lastText.parts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text)
      .join("\n\n")
      .trim()
  }

  /** The turn that took these invites failed: they fail with it. Threads waiting on a subagent the turn started wait on. */
  function failUnstarted(reason: string): OpencodeEvent[] {
    const events: OpencodeEvent[] = []
    for (const [threadId, entry] of pending) {
      if (!entry.delivered || entry.awaitingChild) continue
      pending.delete(threadId)
      events.push({ kind: "failed", threadId, reason })
    }
    answer = null
    answers.clear()
    return events
  }

  /** The session is gone: nothing will ever start for a thread still waiting on it. */
  function failAll(reason: string): OpencodeEvent[] {
    const events: OpencodeEvent[] = [...pending.keys()].map((threadId) => ({ kind: "failed" as const, threadId, reason }))
    pending.clear()
    return events
  }

  /**
   * The lead's turn ended. A thread it took and handed to no subagent ends
   * here: done where the lead replied in the thread itself, done with the
   * lead's reply to riff's prompt where it said something and started no
   * subagent, failed with no answer otherwise. A reply the prompt was queued
   * into says nothing about the thread; only the answer to riff's own prompt
   * is posted.
   */
  function leadFinished(): OpencodeEvent[] {
    closeAnswer()
    const events: OpencodeEvent[] = []
    for (const [threadId, entry] of pending) {
      if (!entry.delivered || entry.awaitingChild) continue
      pending.delete(threadId)
      const reply = entry.inboxId === null ? undefined : answers.get(entry.inboxId)
      if (reply?.startedSubagent) {
        // Started one that has not shown up: it is still to come.
        pending.set(threadId, { ...entry, awaitingChild: true })
        continue
      }
      const text = reply ? joinText(reply) : ""
      if (text) events.push({ kind: "result", threadId, text, summary: resultSummary(0, false), offersPush: false }, { kind: "done", threadId })
      else events.push({ kind: "failed", threadId, reason: NO_ANSWER })
    }
    answers.clear()
    return events
  }

  function tracked(sessionId: string): boolean {
    return sessionId === leadId || children.has(sessionId)
  }

  /** A shell command ran `riff threads reply` for followed threads: each is answered. */
  function replies(sessionId: string, command: string): OpencodeEvent[] {
    const threads = repliedThreads(command, followed)
    const child = children.get(sessionId)
    const events: OpencodeEvent[] = []
    for (const threadId of threads) {
      child?.replied.add(threadId)
      pending.delete(threadId)
      events.push({ kind: "done", threadId })
    }
    return events
  }

  /** The child a subagent call started or continued: tied to the threads it was handed. */
  function settleCall(call: ToolCall, childId: string, directory: string): OpencodeEvent[] {
    if (call.child) return []
    call.child = childId
    const at = spawning.indexOf(call)
    if (at >= 0) spawning.splice(at, 1)
    const child = addChild(childId, "", directory)
    return hand(child, call.threads ?? [])
  }

  function apply(event: ServerEvent): OpencodeEvent[] {
    return tell(applyRaw(event))
  }

  function applyRaw(event: ServerEvent): OpencodeEvent[] {
    const data = event.data ?? {}
    const sessionId = str(data["sessionID"])
    if (!sessionId) return []
    const directory = event.location?.directory ?? ""

    switch (event.type) {
      case "session.created": {
        if (str(data["parentID"]) !== leadId) return []
        const location = data["location"] as { directory?: string } | undefined
        const child = addChild(sessionId, str(data["title"]) ?? "", location?.directory ?? directory)
        const events = bindByTitle(child)
        // The first subagent call still waiting for its child is this one's.
        const call = spawning[0]
        return call ? [...events, ...settleCall(call, sessionId, child.directory)] : events
      }
      case "session.renamed": {
        const child = children.get(sessionId)
        if (!child) return []
        child.title = str(data["title"]) ?? child.title
        return bindByTitle(child)
      }
      case "session.inbox.delivered": {
        if (sessionId !== leadId) return []
        const inboxId = str(data["inboxID"])
        if (!inboxId) return []
        deliveredInbox.add(inboxId)
        closeAnswer()
        answer = { inboxId, threads: new Set(), lastText: null, startedSubagent: false }
        const events: OpencodeEvent[] = []
        for (const [threadId, entry] of pending) {
          if (entry.inboxId !== inboxId) continue
          entry.delivered = true
          answer.threads.add(threadId)
          events.push({ kind: "working", threadId })
        }
        return events
      }
      case "session.execution.started": {
        if (sessionId === leadId) {
          leadTurn = { commands: [] }
          return []
        }
        const child = children.get(sessionId)
        if (!child) return []
        startRun(child)
        return threadsOf(child).map((threadId) => ({ kind: "working" as const, threadId }))
      }
      case "session.execution.succeeded": {
        if (sessionId === leadId) return leadFinished()
        const child = children.get(sessionId)
        return child ? finishRun(child, "succeeded", "") : []
      }
      case "session.execution.failed": {
        const error = data["error"] as { message?: string } | undefined
        const reason = error?.message || "failed"
        if (sessionId === leadId) return failUnstarted(`opencode failed before starting a subagent: ${reason}`)
        const child = children.get(sessionId)
        return child ? finishRun(child, "failed", reason) : []
      }
      case "session.execution.interrupted": {
        const reason = `interrupted (${str(data["reason"]) ?? "unknown"})`
        if (sessionId === leadId) return failUnstarted(`opencode was ${reason} before starting a subagent`)
        const child = children.get(sessionId)
        return child ? finishRun(child, "interrupted", reason) : []
      }
      case "session.idle": {
        // The execution events say how a run ended; idle only stands in when
        // the run's end was missed.
        if (sessionId === leadId) return leadFinished()
        const child = children.get(sessionId)
        return child && child.phase === "running" ? finishRun(child, "succeeded", "") : []
      }
      case "session.archived":
        return sessionId === leadId ? failAll("the opencode session was archived") : []
      case "session.deleted":
        return sessionId === leadId ? failAll("the opencode session was deleted") : []
      case "session.text.ended": {
        const holder = sessionId === leadId ? answer : children.get(sessionId)
        const messageId = str(data["assistantMessageID"])
        const text = str(data["text"])
        if (!holder || !messageId || text === undefined) return []
        if (holder.lastText?.messageId !== messageId) holder.lastText = { messageId, parts: new Map() }
        const ordinal = typeof data["ordinal"] === "number" ? data["ordinal"] : holder.lastText.parts.size
        holder.lastText.parts.set(ordinal, text)
        return []
      }
      case "session.tool.input.started": {
        const id = str(data["id"])
        const name = str(data["name"])
        if (!id || !name || !tracked(sessionId)) return []
        const call: ToolCall = { sessionId, name, paths: [] }
        if (sessionId === leadId && SUBAGENT_TOOLS.has(name)) {
          call.threads = new Set(answer?.threads ?? [])
          if (answer) answer.startedSubagent = true
        }
        tools.set(id, call)
        return []
      }
      case "session.tool.called": {
        const call = tools.get(str(data["id"]) ?? "")
        if (!call) return []
        const input = (data["input"] ?? {}) as Record<string, unknown>
        if (SHELL_TOOLS.has(call.name)) call.command = str(input["command"])
        if (EDIT_TOOLS.has(call.name)) {
          const path = str(input["path"]) ?? str(input["filePath"]) ?? str(input["file_path"])
          if (path) call.paths.push(path)
        }
        if (call.threads) {
          const brief = callText(input)
          for (const threadId of followed) if (titleNamesThread(brief, threadId)) call.threads.add(threadId)
          const continued = str(input["sessionID"]) ?? str(input["session_id"]) ?? str(input["task_id"])
          if (continued) return settleCall(call, continued, directory)
          spawning.push(call)
        }
        return []
      }
      case "session.tool.failed": {
        const id = str(data["id"]) ?? ""
        const call = tools.get(id)
        tools.delete(id)
        if (call) {
          const at = spawning.indexOf(call)
          if (at >= 0) spawning.splice(at, 1)
        }
        return []
      }
      case "session.tool.success": {
        const id = str(data["id"]) ?? ""
        const call = tools.get(id)
        if (!call) return []
        tools.delete(id)
        const metadata = (data["metadata"] ?? {}) as Record<string, unknown>
        if (call.threads) {
          const childId = str(metadata["sessionID"])
          return childId ? settleCall(call, childId, directory) : []
        }
        const child = children.get(call.sessionId)
        if (child && EDIT_TOOLS.has(call.name)) {
          const files = Array.isArray(metadata["files"]) ? (metadata["files"] as { file?: unknown }[]) : []
          const paths = [...call.paths, ...files.map((f) => str(f.file)).filter((f) => f !== undefined)]
          for (const path of paths) child.edited.add(relative(path, child.directory || directory))
        }
        const exit = metadata["exit"]
        const ok = exit === undefined || exit === 0
        if (!call.command || !ok) return []
        if (call.sessionId === leadId) leadTurn.commands.push(call.command)
        const events = replies(call.sessionId, call.command)
        if (isPushCommand(call.command)) {
          if (child) child.pushed = true
          events.push({ kind: "pushed" })
        }
        return events
      }
      default:
        return []
    }
  }

  /**
   * One thread followed after a restart, read back from the lead's messages
   * (oldest first): the turn after riff's last prompt for it, the subagents
   * that turn started or continued, and whether it ended. Returns its events,
   * and the child whose finished run still has to be fetched.
   */
  function recoverThread(
    threadId: string,
    messages: readonly LeadMessage[],
    listed: ReadonlyMap<string, SessionInfo>,
    active: ReadonlySet<string>,
    inbox: string
  ): { events: OpencodeEvent[]; missed: MissedEnd | null } {
    const options = recovering.get(threadId) ?? {}
    recovering.delete(threadId)
    if (options.answered) {
      pending.delete(threadId)
      return { events: [{ kind: "done", threadId }], missed: null }
    }
    const at = messages.findLastIndex((m) => m.type === "user" && m.metadata?.["riffThreadId"] === threadId)
    if (at < 0) {
      // Still in the inbox: queued, and its delivery is not ours to see (the inbox id is gone with the old riff).
      if (inbox.includes(threadId)) return { events: [{ kind: "queued", threadId }], missed: null }
      const oldest = messages[0]?.time?.created
      // The messages read do not reach back to the prompt: nothing to say.
      if (options.since === undefined || oldest === undefined || oldest > options.since) return { events: [], missed: null }
      pending.delete(threadId)
      return { events: [{ kind: "failed", threadId, reason: "opencode has no record of riff's prompt" }], missed: null }
    }
    const prompted = messages[at]!.time?.created ?? 0
    const turn: LeadMessage[] = []
    let ended = false
    for (const message of messages.slice(at + 1)) {
      if (message.type === "user") {
        ended = true
        break
      }
      turn.push(message)
      if (message.type === "idle") {
        ended = true
        break
      }
    }
    const handed = new Set<string>()
    const commands: string[] = []
    let text = ""
    for (const message of turn) {
      for (const part of message.content ?? []) {
        if (part.type === "text" && message.type === "assistant" && part.text) text = part.text
        if (part.type !== "tool" || !part.name) continue
        const input = part.state?.input ?? {}
        if (SUBAGENT_TOOLS.has(part.name)) {
          const childId = str(part.state?.metadata?.["sessionID"]) ?? str(input["sessionID"])
          if (childId) handed.add(childId)
        }
        if (SHELL_TOOLS.has(part.name)) {
          const command = str(input["command"])
          const exit = part.state?.metadata?.["exit"]
          if (command && (exit === undefined || exit === 0)) commands.push(command)
        }
      }
    }
    for (const childId of handed) {
      const info = listed.get(childId)
      const child = addChild(childId, info?.title ?? "", info?.location?.directory ?? "")
      child.handed.add(threadId)
    }
    // A child titled for the thread counts when it started after riff's prompt; an older one answered an earlier round.
    for (const child of children.values()) {
      if (child.titled === threadId && (child.created ?? 0) >= prompted) handed.add(child.id)
    }
    if (repliedThreads(commands.join("\n"), [threadId]).length > 0) {
      pending.delete(threadId)
      return { events: [{ kind: "done", threadId }], missed: null }
    }
    if (handed.size > 0) {
      pending.delete(threadId)
      const ids = [...handed]
      lastChild.set(threadId, ids.at(-1)!)
      const running = ids.find((id) => active.has(id))
      if (running) {
        const child = children.get(running)!
        if (child.phase !== "running") startRun(child)
        return { events: [{ kind: "working", threadId }], missed: null }
      }
      const finished = ids.findLast((id) => listed.get(id)?.outcome)
      if (!finished) return { events: [{ kind: "working", threadId }], missed: null }
      const child = children.get(finished)!
      // Running as far as finishMissed is concerned, so the fetched end is applied to it.
      child.phase = "running"
      return { events: [], missed: { childId: finished, outcome: listed.get(finished)!.outcome!, threads: [threadId] } }
    }
    if (!ended) {
      // The turn goes on: its end settles the thread as a live one would, with what it said so far.
      const inboxId = `recovered:${threadId}`
      pending.set(threadId, { inboxId, delivered: true, awaitingChild: false })
      answers.set(inboxId, {
        inboxId,
        threads: new Set([threadId]),
        lastText: text ? { messageId: "recovered", parts: new Map([[0, text]]) } : null,
        startedSubagent: false,
      })
      return { events: [{ kind: "working", threadId }], missed: null }
    }
    pending.delete(threadId)
    if (text) {
      return {
        events: [{ kind: "result", threadId, text, summary: resultSummary(0, false), offersPush: false }, { kind: "done", threadId }],
        missed: null,
      }
    }
    return { events: [{ kind: "failed", threadId, reason: NO_ANSWER }], missed: null }
  }

  return {
    apply,

    /** The lead accepted a prompt for the thread; `inboxId` is the item it queued. */
    sent(threadId: string, inboxId: string | null): OpencodeEvent[] {
      followed.add(threadId)
      recovering.delete(threadId)
      const delivered = inboxId !== null && deliveredInbox.has(inboxId)
      pending.set(threadId, { inboxId, delivered, awaitingChild: false })
      // A thread sent again is a new round: told queued afresh.
      told.delete(threadId)
      if (!delivered) return tell([{ kind: "queued", threadId }])
      if (answer?.inboxId === inboxId) answer.threads.add(threadId)
      else {
        const past = answers.get(inboxId)
        past?.threads.add(threadId)
      }
      return tell([{ kind: "working", threadId }])
    },

    /**
     * A thread sent before this tracker existed (a restart). Its state is
     * read back from the session (`recover`); a child titled for it that
     * runs now takes it at once.
     */
    follow(threadId: string, options: FollowOptions = {}): OpencodeEvent[] {
      // Sent through this tracker: it already knows more than the session's history would tell.
      if (pending.has(threadId)) return []
      followed.add(threadId)
      if (options.answered) {
        pending.delete(threadId)
        return tell([{ kind: "done", threadId }])
      }
      recovering.set(threadId, options)
      const events: OpencodeEvent[] = []
      for (const child of children.values()) events.push(...bindByTitle(child))
      return tell(events)
    },

    /** The threads followed after a restart whose state is still to be read back from the session. */
    recovering(): string[] {
      return [...recovering.keys()]
    },

    /** How far back the lead's messages must reach for those threads: riff's oldest prompt among them (ms); undefined when none says. */
    recoverSince(): number | undefined {
      const since = [...recovering.values()].map((options) => options.since).filter((at): at is number => at !== undefined)
      return since.length > 0 ? Math.min(...since) : undefined
    },

    /**
     * After a restart: each thread still recovering, read back from the
     * lead's messages (oldest first), the lead's children as listed, the
     * sessions running now, and the lead's inbox as text.
     */
    recover(
      messages: readonly LeadMessage[],
      listed: readonly SessionInfo[],
      active: ReadonlySet<string>,
      inbox: string
    ): { events: OpencodeEvent[]; missed: MissedEnd[] } {
      const byId = new Map(listed.filter((info) => info.parentID === leadId).map((info) => [info.id, info]))
      const events: OpencodeEvent[] = []
      const missed: MissedEnd[] = []
      for (const threadId of [...recovering.keys()]) {
        const recovered = recoverThread(threadId, messages, byId, active, inbox)
        events.push(...recovered.events)
        if (recovered.missed && !missed.some((m) => m.childId === recovered.missed!.childId)) missed.push(recovered.missed)
      }
      return { events: tell(events), missed }
    },

    /**
     * The newest child the thread is tied to. A thread handed over twice gets a
     * second child, and only the newest is the one to stop.
     */
    childOf(threadId: string): string | null {
      return lastChild.get(threadId) ?? null
    },

    /** Whether a child still runs for the thread. */
    running(threadId: string): boolean {
      const id = lastChild.get(threadId)
      const child = id ? children.get(id) : undefined
      return child !== undefined && child.phase !== "finished" && threadsOf(child).includes(threadId)
    },

    /** Stopping the thread: nothing riff follows for it any more, and it ends failed with `reason`. */
    drop(threadId: string, reason = STOPPED): OpencodeEvent[] {
      pending.delete(threadId)
      recovering.delete(threadId)
      const childId = lastChild.get(threadId)
      const child = childId ? children.get(childId) : undefined
      if (child) {
        child.handed.delete(threadId)
        if (child.titled === threadId) child.titled = null
      }
      return tell([{ kind: "failed", threadId, reason }])
    },

    /** Whether riff's prompt for the thread waits in the inbox, not yet taken into a turn. */
    waiting(threadId: string): boolean {
      const entry = pending.get(threadId)
      return entry !== undefined && !entry.delivered
    },

    /** The inbox item riff queued for the thread, while the lead has not taken it. */
    queuedInbox(threadId: string): string | null {
      const entry = pending.get(threadId)
      return entry && !entry.delivered ? entry.inboxId : null
    },

    /**
     * After (re)connecting: the lead's children as listed, and the sessions
     * running now. Returns the events this changes, and the children that
     * finished unseen.
     */
    reconcile(listed: SessionInfo[], active: ReadonlySet<string>): { events: OpencodeEvent[]; missed: MissedEnd[] } {
      const events: OpencodeEvent[] = []
      const missed: MissedEnd[] = []
      for (const info of listed) {
        if (info.parentID !== leadId) continue
        const child = addChild(info.id, info.title ?? "", info.location?.directory ?? "")
        if (info.title) child.title = info.title
        if (info.time?.created !== undefined) child.created = info.time.created
        const wasRunning = child.phase === "running"
        if (active.has(info.id)) {
          if (!wasRunning) startRun(child)
        } else if (wasRunning && info.outcome) {
          missed.push({ childId: info.id, outcome: info.outcome })
        } else if (child.phase === "unknown" && info.outcome) {
          child.phase = "finished"
        }
        // A titled child that is not running is left to `recover`, which knows whether it belongs to the thread's latest round.
        if (!child.titled && [...followed].some((id) => titleNamesThread(child.title, id))) {
          const threadId = [...followed].find((id) => titleNamesThread(child.title, id))!
          child.titled = threadId
          if (active.has(info.id) || !recovering.has(threadId)) events.push(...take(child, threadId))
        }
        if (active.has(info.id) && !wasRunning) {
          for (const threadId of threadsOf(child)) events.push({ kind: "working", threadId })
        }
      }
      return { events: tell(events), missed }
    },

    /** Close a run that ended while the stream was down, with what was fetched for it. */
    finishMissed(childId: string, outcome: MissedEnd["outcome"], text: string, editedFiles: number, threads?: readonly string[]): OpencodeEvent[] {
      const child = children.get(childId)
      if (!child || child.phase !== "running") return []
      const reason = outcome === "interrupted" ? "interrupted" : "failed"
      return tell(finishRun(child, outcome, reason, text, editedFiles, threads))
    },
  }
}

export type Tracker = ReturnType<typeof createTracker>
