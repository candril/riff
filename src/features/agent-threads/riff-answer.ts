/**
 * riff's agent answering in agent threads (spec 121): a message that
 * invites no one goes here. Each thread has an SDK session of its own,
 * kept on the thread as `riffSessionId`, so threads answer side by side
 * and a thread picks its conversation up again after riff restarts.
 */

import { createSignal } from "solid-js"
import type { Agent, AgentFailure, AgentSession } from "../../providers/agent/agent"
import { anchorPosition, messageKey, threadPrompt } from "../../providers/agent/thread-prompt"
import { threadFiles, type StoredAgentThread, type ThreadPatch } from "../../storage/agent-threads"
import type { DiffFile } from "../../utils/diff-parser"
import { describeFailure } from "../chat/entries"
import type { AgentMessage } from "./types"

export interface ThreadStore {
  appendMessage(source: string, threadId: string, message: AgentMessage): Promise<unknown>
  patchThread(source: string, threadId: string, patch: ThreadPatch): Promise<void>
}

const fileStore: ThreadStore = threadFiles()

export interface ThreadAnswererDeps {
  /** riff's agent: `reviewAgent(deps, DEMO_THREAD_REPLY)`, the demo one under `--demo`. Each thread starts a session of it. */
  agent: Agent
  /** The PR the threads belong to, as the store keys it. */
  source: string
  /** The diff the anchors are read against, as it is when a message is sent. */
  files: () => readonly DiffFile[]
  store?: ThreadStore
  now?: () => Date
  /**
   * A message or the session id was written to the thread, so its reader
   * loads it again. An answer stops streaming once this settles, so the
   * stored message replaces it with nothing between.
   */
  saved?: (threadId: string) => void | Promise<void>
  /** The answer streaming in for a thread grew, or ended (null). */
  streamed?: (threadId: string, text: string | null) => void
}

export const INTERRUPTED_MARK = "_(stopped)_"

export const failureNote = (failure: AgentFailure) => `riff's agent could not answer. ${describeFailure(failure)}`

interface Conversation {
  thread: StoredAgentThread
  session: AgentSession | null
  /** The stored session to resume when the next session opens; used once. */
  resumeId: string | null
  /** Whether the session already holds the thread, so a question carries only what is new. */
  primed: boolean
  /** Messages the session has read, or written itself. */
  seen: Set<string>
  busy: boolean
  /** Bumped when a session is dropped, so its late events are ignored. */
  generation: number
  waiters: Array<() => void>
}

/**
 * A resumed session read everything up to its own last answer. Anything
 * after it (the reviewer's question, opencode's result) is new to it.
 */
function seenByStoredSession(thread: StoredAgentThread): Set<string> {
  const lastRiff = thread.messages.findLastIndex((m) => m.author === "riff")
  return new Set(thread.messages.slice(0, lastRiff + 1).map(messageKey))
}

export type ThreadAnswerer = ReturnType<typeof createThreadAnswerer>

export function createThreadAnswerer(deps: ThreadAnswererDeps) {
  const store = deps.store ?? fileStore
  const now = deps.now ?? (() => new Date())
  const conversations = new Map<string, Conversation>()
  let closed = false
  const [pendingText, setPendingText] = createSignal<ReadonlyMap<string, string>>(new Map())

  const setPending = (id: string, text: string | null) => {
    setPendingText((current) => {
      const next = new Map(current)
      if (text === null) next.delete(id)
      else next.set(id, text)
      return next
    })
    deps.streamed?.(id, text)
  }

  function conversationOf(thread: StoredAgentThread): Conversation {
    const known = conversations.get(thread.id)
    if (known) return known
    const resumeId = thread.riffSessionId ?? null
    const conversation: Conversation = {
      thread,
      session: null,
      resumeId,
      primed: resumeId !== null,
      seen: resumeId ? seenByStoredSession(thread) : new Set(),
      busy: false,
      generation: 0,
      waiters: [],
    }
    conversations.set(thread.id, conversation)
    return conversation
  }

  // One thread's writes go in order: a failure's `riffSessionId: null` must not land before the id it clears.
  const writes = new Map<string, Promise<void>>()

  /** Errors writing the thread are swallowed: the panel reads the files, and a lost write shows as a missing message. */
  function write(id: string, run: () => Promise<unknown>): Promise<void> {
    const queued = (writes.get(id) ?? Promise.resolve()).then(async () => {
      await run().catch(() => {})
      await Promise.resolve(deps.saved?.(id)).catch(() => {})
    })
    writes.set(id, queued)
    return queued
  }

  /**
   * Closes the session; the next question opens a fresh one, sent the whole thread.
   * `forget` also marks every message unread, for a session lost before it read the question.
   */
  function drop(conversation: Conversation, forget: boolean) {
    conversation.generation++
    conversation.session?.close()
    conversation.session = null
    conversation.primed = false
    if (forget) conversation.seen.clear()
  }

  function settle(conversation: Conversation) {
    const waiters = conversation.waiters
    conversation.waiters = []
    for (const resolve of waiters) resolve()
  }

  function open(conversation: Conversation): AgentSession {
    const id = conversation.thread.id
    const generation = conversation.generation
    const current = () => conversation.generation === generation
    let text = ""
    const resume = conversation.resumeId
    conversation.resumeId = null

    const finish = async (body: string | null) => {
      text = ""
      if (body) {
        const message: AgentMessage = { author: "riff", at: now().toISOString(), body }
        conversation.seen.add(messageKey(message))
        conversation.thread = { ...conversation.thread, messages: [...conversation.thread.messages, message] }
        await write(id, () => store.appendMessage(deps.source, id, message))
      }
      // Closed while the message was written: close() already cleared what streamed, and nothing is asked again.
      if (closed) return
      setPending(id, null)
      conversation.busy = false
      next(conversation)
    }

    return deps.agent.start(
      {
        sessionStarted: (sessionId) => {
          if (current()) void write(id, () => store.patchThread(deps.source, id, { riffSessionId: sessionId }))
        },
        // The question already went as only what is new; a fresh session needs the whole thread, so it starts over.
        sessionLost: () => {
          if (!current()) return
          drop(conversation, true)
          send(conversation)
        },
        text: (chunk) => {
          if (!current()) return
          text += chunk
          setPending(id, text)
        },
        readFailed: () => {},
        answerDone: ({ interrupted }) => {
          if (!current()) return
          const body = text.trim()
          void finish(interrupted ? (body ? `${body}\n\n${INTERRUPTED_MARK}` : null) : body || null)
        },
        // What a failed turn left in the session is unknown, so the next question opens a fresh one with
        // the whole thread, also after a restart. The failed question is not asked again on its own: a
        // missing login or a usage limit would only fail once more.
        failed: (failure) => {
          if (!current()) return
          drop(conversation, false)
          conversation.thread = { ...conversation.thread, riffSessionId: undefined }
          void write(id, () => store.patchThread(deps.source, id, { riffSessionId: null }))
          void finish(failureNote(failure))
        },
      },
      resume,
    )
  }

  function send(conversation: Conversation) {
    const { thread } = conversation
    const unread = thread.messages.filter((m) => m.author !== "riff" && !conversation.seen.has(messageKey(m)))
    if (unread.length === 0) {
      conversation.busy = false
      settle(conversation)
      return
    }
    const full = !conversation.primed
    const prompt = full ? threadPrompt(thread, thread.messages, "full") : threadPrompt(thread, unread, "new")
    for (const m of full ? thread.messages : unread) conversation.seen.add(messageKey(m))
    conversation.primed = true
    conversation.busy = true
    setPending(thread.id, "")
    conversation.session ??= open(conversation)
    conversation.session.send(prompt, anchorPosition(thread.anchor, deps.files()), [])
  }

  function next(conversation: Conversation) {
    if (!conversation.busy) send(conversation)
  }

  return {
    /**
     * Answers what is new in `thread`, which already holds the reviewer's
     * message. While an answer is under way the thread is kept and asked
     * again when it ends. Resolves once nothing in the thread is left unanswered.
     */
    answer(thread: StoredAgentThread): Promise<void> {
      const conversation = conversationOf(thread)
      conversation.thread = thread
      const done = new Promise<void>((resolve) => conversation.waiters.push(resolve))
      next(conversation)
      return done
    },
    /** The answer streaming in for a thread; "" before its first word, null when none is under way. */
    pending: (threadId: string): string | null => pendingText().get(threadId) ?? null,
    answering: (threadId: string) => pendingText().has(threadId),
    interrupt(threadId: string) {
      const conversation = conversations.get(threadId)
      if (conversation?.busy) conversation.session?.interrupt()
    },
    close() {
      closed = true
      for (const conversation of conversations.values()) {
        conversation.generation++
        conversation.session?.close()
        settle(conversation)
      }
      conversations.clear()
      for (const id of pendingText().keys()) deps.streamed?.(id, null)
      setPendingText(new Map())
    },
  }
}
