/**
 * The PR's agent threads (spec 121) and the panel that lists them: which
 * threads are loaded, whether the panel is open, and the row it
 * highlights. The panel sits where the human thread panel does, and only
 * one of the two shows at a time. Agent threads never enter
 * `state.comments` (adapter.ts says why), so they live here rather than in
 * AppState (ADR-003). `load` reads them from wherever they are kept; until
 * the store exists that is a loader in memory.
 */

import { createSignal } from "solid-js"
import { createComposerPickersState } from "../inline-comment-overlay/composer-pickers-state"
import { agentThreadStops } from "./adapter"
import type { AgentThread, AgentThreadAnchor } from "./types"

/** What the panel's composer writes: a new thread on a line, a range or the PR (a null anchor), or a reply. */
export type AgentComposing = { kind: "new"; anchor: AgentThreadAnchor | null } | { kind: "reply"; threadId: string }

export type AgentThreadsState = ReturnType<typeof createAgentThreadsState>

/** The threads a review has, read afresh on every reload. */
export type AgentThreadsLoader = () => readonly AgentThread[] | Promise<readonly AgentThread[]>

export const noAgentThreads: AgentThreadsLoader = () => []

export function createAgentThreadsState(loader: AgentThreadsLoader = noAgentThreads) {
  const [threads, setThreads] = createSignal<readonly AgentThread[]>([])
  const [open, setOpen] = createSignal(false)
  const [highlightedIndex, setHighlightedIndex] = createSignal(0)
  const [composing, setComposing] = createSignal<AgentComposing | null>(null)
  const [linkedSession, setLinkedSession] = createSignal<string | null>(null)
  // Only the mention picker is used, for `@opencode`; the rest go unset.
  const pickers = createComposerPickersState()

  const clampHighlight = (list: readonly AgentThread[]) =>
    setHighlightedIndex((at) => Math.max(0, Math.min(at, agentThreadStops(list) - 1)))

  return {
    threads,
    open,
    highlightedIndex,
    /** What the composer is writing, or null while it is closed. */
    composing,
    /** The PR's opencode session as cardo names it, or null: `@opencode` is offered and delivered only with one. */
    linkedSession,
    setLinkedSession,
    /** The `@opencode` completion while it is being typed. */
    mention: pickers.mention,
    setMention: pickers.setMention,
    moveMention: pickers.moveMention,
    compose(next: AgentComposing) {
      pickers.clear()
      setComposing(next)
    },
    stopComposing() {
      pickers.clear()
      setComposing(null)
    },
    /** A thread riff itself wrote, which the watcher does not report back. */
    upsert(thread: AgentThread) {
      const list = threads()
      const at = list.findIndex((t) => t.id === thread.id)
      const next = at < 0 ? [...list, thread] : list.map((t, i) => (i === at ? thread : t))
      setThreads(next)
      clampHighlight(next)
    },
    /** Whether any thread's subagent is at work, which keeps the spinner turning. */
    working: () => threads().some((thread) => thread.state === "working"),
    async load() {
      const loaded = await loader()
      setThreads(loaded)
      clampHighlight(loaded)
    },
    set(next: readonly AgentThread[]) {
      setThreads(next)
      clampHighlight(next)
    },
    show() {
      setOpen(true)
    },
    hide() {
      setOpen(false)
      pickers.clear()
      setComposing(null)
    },
    /** j and k: one stop down or up, held at the ends. */
    move(delta: number) {
      const last = Math.max(0, agentThreadStops(threads()) - 1)
      setHighlightedIndex((at) => Math.max(0, Math.min(last, at + delta)))
    },
    /** Puts the highlight on a stop, held to the list. */
    highlight(index: number) {
      setHighlightedIndex(index)
      clampHighlight(threads())
    },
    /** A switch to another review: the threads were that review's, and the panel opens on the next one's own. */
    reset() {
      setThreads([])
      setOpen(false)
      setHighlightedIndex(0)
      pickers.clear()
      setComposing(null)
      setLinkedSession(null)
    },
  }
}
