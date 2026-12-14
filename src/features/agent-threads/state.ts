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
import { agentThreadStops, type AgentPanelView } from "./adapter"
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
  const [streaming, setStreamingMap] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [openShelves, setOpenShelves] = createSignal<ReadonlySet<string>>(new Set())
  const view = (): AgentPanelView => ({ streaming: streaming(), openShelves: openShelves() })
  // Only the mention picker's session is used, for the `@` attach picker (attach.ts); the rest go unset.
  const pickers = createComposerPickersState()
  let loadsStarted = 0
  let loadApplied = 0

  const clampHighlight = (list: readonly AgentThread[]) =>
    setHighlightedIndex((at) => Math.max(0, Math.min(at, agentThreadStops(list, view()) - 1)))

  return {
    threads,
    open,
    highlightedIndex,
    /** What the composer is writing, or null while it is closed. */
    composing,
    /** The PR's opencode session as cardo names it, or null: `@opencode` is offered and delivered only with one. */
    linkedSession,
    setLinkedSession,
    /** riff's answers streaming in, by thread id; "" before the first word. */
    streaming,
    /** The files whose shelf of resolved threads is open, "" for the PR's. */
    openShelves,
    /** What the panel draws beyond the threads, for counting its stops. */
    view,
    /** An answer streamed on, or ended (null): the stored message takes its place once it is loaded. */
    setStreaming(threadId: string, text: string | null) {
      setStreamingMap((current) => {
        const next = new Map(current)
        if (text === null) next.delete(threadId)
        else next.set(threadId, text)
        return next
      })
    },
    toggleShelf(filename: string) {
      setOpenShelves((current) => {
        const next = new Set(current)
        if (!next.delete(filename)) next.add(filename)
        return next
      })
      clampHighlight(threads())
    },
    /** The `@` being typed, which the attach picker completes. */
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
    /**
     * Reads run side by side (the answerer, opencode's reports, the invite and the watcher each reload),
     * so an older read can settle after a newer one; it is dropped rather than put back what the files said before.
     */
    async load() {
      const ticket = ++loadsStarted
      const loaded = await loader()
      if (ticket <= loadApplied) return
      loadApplied = ticket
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
      const last = Math.max(0, agentThreadStops(threads(), view()) - 1)
      setHighlightedIndex((at) => Math.max(0, Math.min(last, at + delta)))
    },
    /** Puts the highlight on a stop, held to the list. */
    highlight(index: number) {
      setHighlightedIndex(index)
      clampHighlight(threads())
    },
    /** A switch to another review: the threads were that review's, and the panel opens on the next one's own. */
    reset() {
      // A read still out belongs to the review left behind.
      loadApplied = loadsStarted
      setThreads([])
      setOpen(false)
      setHighlightedIndex(0)
      pickers.clear()
      setComposing(null)
      setLinkedSession(null)
      setStreamingMap(new Map())
      setOpenShelves(new Set<string>())
    },
  }
}
