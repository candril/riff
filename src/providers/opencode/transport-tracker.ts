/**
 * The state machine behind the opencode transport: it reads the server's
 * events (opencode 2.4 `/api/event`) and turns what the lead session and its
 * subagents do into per-thread events. No I/O, so a recorded stream replays
 * through it as is.
 */
import {
  isPushCommand,
  offersPush,
  resultSummary,
  titleNamesThread,
  type OpencodeEvent,
} from "./transport"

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
}

type Phase = "unknown" | "running" | "finished"

interface Child {
  id: string
  title: string
  directory: string
  threadId: string | null
  phase: Phase
  lastText: { messageId: string; parts: Map<number, string> } | null
  edited: Set<string>
  pushed: boolean
}

interface Pending {
  inboxId: string | null
  delivered: boolean
  /**
   * The lead's turn that took the invite ended without a subagent for it:
   * the lead chose to wait (queued behind another thread, say). The thread
   * stays queued for as long as the session is there.
   */
  deferred: boolean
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
  lastText: { messageId: string; parts: Map<number, string> } | null
  startedSubagent: boolean
}

interface ToolCall {
  sessionId: string
  name: string
  command?: string
  paths: string[]
}

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch"])
const SHELL_TOOLS = new Set(["shell", "bash"])
const SUBAGENT_TOOLS = new Set(["subagent", "task"])

export const NOT_STARTED = "stopped before opencode started it"

/** A child that finished while the stream was down; its final text has to be fetched. */
export interface MissedEnd {
  childId: string
  outcome: "succeeded" | "failed" | "interrupted"
}

export function createTracker(leadId: string) {
  const children = new Map<string, Child>()
  const followed = new Set<string>()
  const pending = new Map<string, Pending>()
  const deliveredInbox = new Set<string>()
  const tools = new Map<string, ToolCall>()
  let leadTurn: LeadTurn = { commands: [] }
  let answer: Answer | null = null
  const answers = new Map<string, Answer>()

  function closeAnswer() {
    if (answer) answers.set(answer.inboxId, answer)
    answer = null
  }

  function str(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined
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
      threadId: null,
      phase: "unknown",
      lastText: null,
      edited: new Set(),
      pushed: false,
    }
    children.set(id, child)
    return child
  }

  function bind(child: Child): OpencodeEvent[] {
    if (child.threadId) return []
    const threadId = [...followed].find((id) => titleNamesThread(child.title, id))
    if (!threadId) return []
    child.threadId = threadId
    pending.delete(threadId)
    return child.phase === "running" ? [{ kind: "working", threadId }] : []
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
    editedCount?: number
  ): OpencodeEvent[] {
    child.phase = "finished"
    const threadId = child.threadId
    if (!threadId) return []
    if (outcome === "failed") return [{ kind: "failed", threadId, reason }]
    if (outcome === "interrupted") return [{ kind: "failed", threadId, reason }]
    const finalText = text ?? joinText(child)
    const edited = editedCount ?? child.edited.size
    return [
      {
        kind: "result",
        threadId,
        text: finalText,
        summary: resultSummary(edited, child.pushed),
        offersPush: offersPush(finalText, edited, child.pushed),
      },
      { kind: "done", threadId },
    ]
  }

  function joinText(holder: { lastText: Child["lastText"] }): string {
    if (!holder.lastText) return ""
    return [...holder.lastText.parts.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, text]) => text)
      .join("\n\n")
      .trim()
  }

  /** The turn that took these invites failed: they fail with it. Threads the lead deferred earlier wait on. */
  function failUnstarted(reason: string): OpencodeEvent[] {
    const events: OpencodeEvent[] = []
    for (const [threadId, entry] of pending) {
      if (!entry.delivered || entry.deferred) continue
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

  /** Whether the lead answered the thread itself in this turn, with `riff threads reply <id or prefix>`. */
  function repliedTo(threadId: string): boolean {
    return leadTurn.commands.some((command) => {
      const at = command.search(/\briff\s+threads\s+reply\b/)
      if (at < 0) return false
      const words = command.slice(at).split(/\s+/).slice(3)
      return words.some((word) => {
        const id = word.replace(/^["']|["']$/g, "")
        return id.length >= 4 && threadId.startsWith(id)
      })
    })
  }

  /**
   * The lead's turn ended with invites it took and started no subagent for:
   * it deferred them. Each stays queued. A thread gets the lead's reply to
   * riff's own prompt for it, which says why, but only when that reply
   * started no subagent and the lead did not reply in the thread itself:
   * the rest of the turn is about other work the prompt was queued into.
   */
  function leadFinished(): OpencodeEvent[] {
    closeAnswer()
    const events: OpencodeEvent[] = []
    for (const [threadId, entry] of pending) {
      if (!entry.delivered || entry.deferred) continue
      entry.deferred = true
      const reply = entry.inboxId === null ? undefined : answers.get(entry.inboxId)
      const text = reply && !reply.startedSubagent && !repliedTo(threadId) ? joinText(reply) : ""
      events.push({ kind: "deferred", threadId, text })
    }
    answers.clear()
    return events
  }

  function tracked(sessionId: string): boolean {
    return sessionId === leadId || children.has(sessionId)
  }

  function apply(event: ServerEvent): OpencodeEvent[] {
    const data = event.data ?? {}
    const sessionId = str(data["sessionID"])
    if (!sessionId) return []
    const directory = event.location?.directory ?? ""

    switch (event.type) {
      case "session.created": {
        if (str(data["parentID"]) !== leadId) return []
        const location = data["location"] as { directory?: string } | undefined
        const child = addChild(sessionId, str(data["title"]) ?? "", location?.directory ?? directory)
        return bind(child)
      }
      case "session.renamed": {
        const child = children.get(sessionId)
        if (!child) return []
        child.title = str(data["title"]) ?? child.title
        return bind(child)
      }
      case "session.inbox.delivered": {
        if (sessionId !== leadId) return []
        const inboxId = str(data["inboxID"])
        if (!inboxId) return []
        deliveredInbox.add(inboxId)
        for (const entry of pending.values()) if (entry.inboxId === inboxId) entry.delivered = true
        closeAnswer()
        answer = { inboxId, lastText: null, startedSubagent: false }
        return []
      }
      case "session.execution.started": {
        if (sessionId === leadId) {
          leadTurn = { commands: [] }
          return []
        }
        const child = children.get(sessionId)
        if (!child) return []
        startRun(child)
        return child.threadId ? [{ kind: "working", threadId: child.threadId }] : []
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
        const child = sessionId === leadId ? answer : children.get(sessionId)
        const messageId = str(data["assistantMessageID"])
        const text = str(data["text"])
        if (!child || !messageId || text === undefined) return []
        if (child.lastText?.messageId !== messageId) child.lastText = { messageId, parts: new Map() }
        const ordinal = typeof data["ordinal"] === "number" ? data["ordinal"] : child.lastText.parts.size
        child.lastText.parts.set(ordinal, text)
        return []
      }
      case "session.tool.input.started": {
        const id = str(data["id"])
        const name = str(data["name"])
        if (!id || !name || !tracked(sessionId)) return []
        tools.set(id, { sessionId, name, paths: [] })
        if (sessionId === leadId && answer && SUBAGENT_TOOLS.has(name)) answer.startedSubagent = true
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
        return []
      }
      case "session.tool.failed": {
        tools.delete(str(data["id"]) ?? "")
        return []
      }
      case "session.tool.success": {
        const id = str(data["id"]) ?? ""
        const call = tools.get(id)
        if (!call) return []
        tools.delete(id)
        const metadata = (data["metadata"] ?? {}) as Record<string, unknown>
        const child = children.get(call.sessionId)
        if (child && EDIT_TOOLS.has(call.name)) {
          const files = Array.isArray(metadata["files"]) ? (metadata["files"] as { file?: unknown }[]) : []
          const paths = [...call.paths, ...files.map((f) => str(f.file)).filter((f) => f !== undefined)]
          for (const path of paths) child.edited.add(relative(path, child.directory || directory))
        }
        const exit = metadata["exit"]
        if (call.sessionId === leadId && call.command && (exit === undefined || exit === 0)) leadTurn.commands.push(call.command)
        if (call.command && isPushCommand(call.command) && (exit === undefined || exit === 0)) {
          if (child) child.pushed = true
          return [{ kind: "pushed" }]
        }
        return []
      }
      default:
        return []
    }
  }

  return {
    apply,

    /** The lead accepted a prompt for the thread; `inboxId` is the item it queued. */
    sent(threadId: string, inboxId: string | null): OpencodeEvent[] {
      followed.add(threadId)
      pending.set(threadId, { inboxId, delivered: inboxId !== null && deliveredInbox.has(inboxId), deferred: false })
      return [{ kind: "queued", threadId }]
    },

    /**
     * A thread sent before this tracker existed. Until a subagent for it
     * shows up it counts as deferred: it waits, and fails only when the
     * session goes.
     */
    follow(threadId: string): OpencodeEvent[] {
      followed.add(threadId)
      const events: OpencodeEvent[] = []
      for (const child of children.values()) events.push(...bind(child))
      const taken = [...children.values()].some((child) => child.threadId === threadId)
      if (!taken && !pending.has(threadId)) pending.set(threadId, { inboxId: null, delivered: true, deferred: true })
      return events
    },

    /**
     * The newest child the thread is tied to. A thread handed over twice gets a
     * second child, and only the newest is the one to stop.
     */
    childOf(threadId: string): string | null {
      let found: string | null = null
      for (const child of children.values()) if (child.threadId === threadId) found = child.id
      return found
    },

    /** Interrupting a thread nothing runs for yet. */
    drop(threadId: string): OpencodeEvent[] {
      if (!pending.delete(threadId)) return []
      return [{ kind: "failed", threadId, reason: NOT_STARTED }]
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
        const wasRunning = child.phase === "running"
        if (active.has(info.id)) {
          if (!wasRunning) startRun(child)
        } else if (wasRunning && info.outcome) {
          missed.push({ childId: info.id, outcome: info.outcome })
        }
        events.push(...bind(child))
        if (active.has(info.id) && !wasRunning && child.threadId && !events.some((e) => e.kind === "working" && e.threadId === child.threadId)) {
          events.push({ kind: "working", threadId: child.threadId })
        }
      }
      return { events, missed }
    },

    /** Close a run that ended while the stream was down, with what was fetched for it. */
    finishMissed(childId: string, outcome: MissedEnd["outcome"], text: string, editedFiles: number): OpencodeEvent[] {
      const child = children.get(childId)
      if (!child || child.phase !== "running") return []
      const reason = outcome === "interrupted" ? "interrupted" : "failed"
      return finishRun(child, outcome, reason, text, editedFiles)
    },
  }
}

export type Tracker = ReturnType<typeof createTracker>
