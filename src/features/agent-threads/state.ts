/**
 * The PR's agent threads (spec 121) and the panel that lists them: which
 * threads are loaded, whether the panel is open, and the row it
 * highlights. The panel sits where the human thread panel does, and only
 * one of the two shows at a time. Agent threads never enter
 * `state.comments` (adapter.ts says why), so they live here rather than in
 * AppState (ADR-003). `load` reads them from wherever they are kept; until
 * the store exists that is a loader in memory.
 */

import { batch, createSignal } from "solid-js"
import { createComposerPickersState } from "../inline-comment-overlay/composer-pickers-state"
import { agentAdjacentThreadStop, agentPanelStops, agentPanelThreads, agentStopAt, agentThreadStopOf, agentThreadStops, type AgentPanelView } from "./adapter"
import { cachedSideLines, placeAgentThreads } from "./drift"
import type { FileContentCache } from "../file-content/state"
import type { AgentThread, AgentThreadAnchor } from "./types"

/** A resolved thread starts folded, and so does one whose line is gone: there is nothing on the diff it is about. */
function foldedByDefault(thread: AgentThread): boolean {
  return thread.resolved || thread.placement?.kind === "lost"
}

function latestOpenThread(threads: readonly AgentThread[]): AgentThread | null {
  const latest = (thread: AgentThread) => Math.max(...thread.messages.map((m) => Date.parse(m.at)))
  return threads.filter((t) => !foldedByDefault(t) && t.messages.length > 0).reduce<AgentThread | null>((best, t) => (!best || latest(t) >= latest(best) ? t : best), null)
}

/** What the panel's composer writes: a new thread on a line, a range or the PR (a null anchor), or a reply. */
export type AgentComposing = { kind: "new"; anchor: AgentThreadAnchor | null } | { kind: "reply"; threadId: string }

export type AgentThreadsState = ReturnType<typeof createAgentThreadsState>

/** The threads a review has, read afresh on every reload. */
export type AgentThreadsLoader = () => readonly AgentThread[] | Promise<readonly AgentThread[]>

export const noAgentThreads: AgentThreadsLoader = () => []

/**
 * `contents` is riff's cache of the files' two sides: a thread whose line
 * moved there is drawn where it went, and one whose line is gone is marked
 * lost (drift.ts). Without it every thread sits on its stored line.
 */
export function createAgentThreadsState(loader: AgentThreadsLoader = noAgentThreads, contents?: () => FileContentCache) {
  const [stored, setThreads] = createSignal<readonly AgentThread[]>([])
  // threads() is read many times a frame; it is placed again only when the threads or the files change.
  let placedFor: { stored: readonly AgentThread[]; contents: FileContentCache | undefined; placed: readonly AgentThread[] } | null = null
  const threads = (): readonly AgentThread[] => {
    const list = stored()
    const files = contents?.()
    if (placedFor && placedFor.stored === list && placedFor.contents === files) return placedFor.placed
    const placed = files ? placeAgentThreads(list, cachedSideLines(files)) : list
    placedFor = { stored: list, contents: files, placed }
    return placed
  }
  const [open, setOpen] = createSignal(false)
  const [highlightedIndex, setHighlightedIndex] = createSignal(0)
  const [composing, setComposing] = createSignal<AgentComposing | null>(null)
  const [linkedSession, setLinkedSessionId] = createSignal<string | null>(null)
  const [linkedTitle, setLinkedTitle] = createSignal<string | null>(null)
  const setLinkedSession = (sessionId: string | null) =>
    batch(() => {
      if (sessionId !== linkedSession()) setLinkedTitle(null)
      setLinkedSessionId(sessionId)
    })
  const [streaming, setStreamingMap] = createSignal<ReadonlyMap<string, string>>(new Map())
  const [openShelves, setOpenShelves] = createSignal<ReadonlySet<string>>(new Set())
  const [toggledThreads, setToggledThreads] = createSignal<ReadonlySet<string>>(new Set())
  const [openOnly, setOpenOnly] = createSignal(false)
  const [filter, setFilterText] = createSignal("")
  const [filterInput, setFilterInput] = createSignal(false)
  const view = (): AgentPanelView => ({ streaming: streaming(), openShelves: openShelves(), toggledThreads: toggledThreads(), openOnly: openOnly(), filter: filter() })
  // Only the mention picker's session is used, for the `/` command picker (slash.ts); the rest go unset.
  const pickers = createComposerPickersState()
  // The folds before a new thread's composer folded every thread, for Escape to put back.
  let foldsBeforeNew: ReadonlySet<string> | null = null
  let loadsStarted = 0
  let loadApplied = 0

  const clampHighlight = (list: readonly AgentThread[]) =>
    setHighlightedIndex((at) => Math.max(0, Math.min(at, agentThreadStops(list, view()) - 1)))
  const setOpenOnlyKeeping = (on: boolean) => {
    if (on === openOnly()) return
    const before = agentStopAt(threads(), highlightedIndex(), view())
    setOpenOnly(on)
    const kept = before ? agentPanelStops(threads(), view()).findIndex((stop) => stop.id === before.id) : -1
    if (kept >= 0) setHighlightedIndex(kept)
    else clampHighlight(threads())
  }
  // The flips that leave `threadId` drawn open and every other thread folded, whatever its default.
  const foldAllBut = (threadId: string | null) =>
    setToggledThreads(new Set(threads().filter((t) => (t.id === threadId) === foldedByDefault(t)).map((t) => t.id)))
  const setToggled = (threadId: string, on: boolean) =>
    setToggledThreads((current) => {
      if (current.has(threadId) === on) return current
      const next = new Set(current)
      if (on) next.add(threadId)
      else next.delete(threadId)
      return next
    })
  /**
   * The highlight on a thread, drawn open: its shelf opened if it is
   * resolved and its fold flipped if it is folded, as the human panel's
   * `expandThreadFor` opens the thread it is asked for.
   */
  const openOn = (threadId: string) => {
    const thread = threads().find((t) => t.id === threadId)
    if (!thread) return
    // Asked for by name, a resolved thread is shown even under H, and one `/` left out even under the filter.
    if (thread.resolved && openOnly()) setOpenOnly(false)
    if (!agentPanelThreads(threads(), view()).includes(thread)) {
      setFilterText("")
      setFilterInput(false)
    }
    const shelf = thread.anchor?.filename ?? ""
    if (thread.resolved && !openShelves().has(shelf)) setOpenShelves((current) => new Set([...current, shelf]))
    if (foldedByDefault(thread) !== toggledThreads().has(threadId)) setToggled(threadId, !toggledThreads().has(threadId))
    const at = agentThreadStopOf(threads(), threadId, view())
    if (at !== null) setHighlightedIndex(at)
  }

  return {
    /** The threads where the files have them now (`placeAgentThreads`); what the panel, the signs and the keys read. */
    threads,
    /** The threads as stored, their anchors where they were written. */
    stored,
    open,
    highlightedIndex,
    /** What the composer is writing, or null while it is closed. */
    composing,
    /** The PR's opencode session as cardo names it, or null: `/opencode` is offered and delivered only with one. */
    linkedSession,
    setLinkedSession,
    /** The linked session's title as opencode has it, null until looked up or for an untitled one. */
    linkedTitle,
    /** Kept only while `sessionId` is still the one linked: a lookup can outlast the link it was for. */
    setLinkedTitle(sessionId: string, title: string | null) {
      if (linkedSession() === sessionId) setLinkedTitle(title)
    },
    /** riff's answers streaming in, by thread id; "" before the first word. */
    streaming,
    /** The files whose shelf of resolved threads is open, "" for the PR's. */
    openShelves,
    /**
     * The threads flipped away from their default fold: a resolved thread is folded unless it is here, an open one
     * is folded while it is. Kept by id, so a fold outlasts the reloads that rebuild the threads; set afresh only
     * as the panel opens (`openFocused`) and as a thread is started.
     */
    toggledThreads,
    /** H, as on the human panel: resolved threads left out, shelf and all. */
    openOnly,
    /** The highlight stays on the row it was on where that row is still drawn. */
    toggleOpenOnly() {
      setOpenOnlyKeeping(!openOnly())
    },
    /** H as the review's panels file has it, read as the review loads. */
    setOpenOnly(on: boolean) {
      setOpenOnlyKeeping(on)
    },
    /** `/`, as on the human panel (spec 065): what the threads are narrowed to, and whether it is being typed. */
    filter,
    filterInput,
    /** Opens the prompt on the filter there is, so it is edited rather than retyped. */
    startFilter() {
      setFilterInput(true)
    },
    /** Each keystroke narrows afresh, from the top, as the human panel's does. */
    setFilter(value: string) {
      setFilterText(value)
      setHighlightedIndex(0)
      clampHighlight(threads())
    },
    /** Enter: keep what the filter left and hand the keys back. */
    commitFilter() {
      setFilterInput(false)
    },
    /** Escape: drop the filter entirely. */
    clearFilter() {
      setFilterText("")
      setFilterInput(false)
      clampHighlight(threads())
    },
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
    /** za, as on the human panel: folds or unfolds a thread, the highlight kept on its row rather than on a reply the fold hides. */
    toggleFold(threadId: string) {
      setToggled(threadId, !toggledThreads().has(threadId))
      const at = agentThreadStopOf(threads(), threadId, view())
      if (at !== null) setHighlightedIndex(at)
      else clampHighlight(threads())
    },
    /** Resolving or reopening moves the thread's default fold, and the reader's flip of the old one goes with it, as `setThreadResolved` does. */
    clearFold(threadId: string) {
      setToggled(threadId, false)
      clampHighlight(threads())
    },
    openOn,
    /**
     * Unlike the human panel, the agent panel opens on one thread: the one
     * asked for (Ctrl-r at a thread's line), else the open thread with the
     * latest message, drawn open and highlighted, every other folded to its
     * row, which still says when its agent is working or has answered.
     */
    openFocused(threadId: string | null) {
      const focus = threadId ?? latestOpenThread(agentPanelThreads(threads(), view()))?.id ?? null
      foldAllBut(focus)
      if (focus) openOn(focus)
      else clampHighlight(threads())
    },
    /** J and K: the first row of the next or the previous thread or shelf, held at the ends. */
    moveThread(delta: 1 | -1) {
      const at = agentAdjacentThreadStop(threads(), highlightedIndex(), delta, view())
      if (at !== null) setHighlightedIndex(at)
    },
    /** The leading `/` being typed, which the command picker completes. */
    slash: pickers.mention,
    setSlash: pickers.setMention,
    moveSlash: pickers.moveMention,
    /** A new thread folds every other as its composer opens, before anything is sent: it is what the reviewer is on now. */
    compose(next: AgentComposing) {
      pickers.clear()
      if (next.kind === "new" && composing()?.kind !== "new") {
        foldsBeforeNew = toggledThreads()
        foldAllBut(null)
        clampHighlight(threads())
      }
      setComposing(next)
    },
    /** The new thread's anchor completed while its message is typed (start.ts): the composer and its pickers carry on. */
    completeNewAnchor(from: AgentThreadAnchor, to: AgentThreadAnchor) {
      const current = composing()
      if (current?.kind === "new" && current.anchor === from) setComposing({ kind: "new", anchor: to })
    },
    /** The message went: the folds stay as the new thread left them. */
    stopComposing() {
      pickers.clear()
      foldsBeforeNew = null
      setComposing(null)
    },
    /** Escape: the message dropped, and the folds a new thread's composer made put back as they were. */
    cancelComposing() {
      pickers.clear()
      if (foldsBeforeNew) {
        setToggledThreads(foldsBeforeNew)
        clampHighlight(threads())
      }
      foldsBeforeNew = null
      setComposing(null)
    },
    /** A thread riff itself wrote, which the watcher does not report back. */
    upsert(thread: AgentThread) {
      const list = stored()
      const at = list.findIndex((t) => t.id === thread.id)
      // A thread read off threads() is placed: its anchor goes back to the stored one, which placing never rewrites.
      const { placement, ...rest } = thread
      const own = placement && at >= 0 ? { ...rest, anchor: list[at]!.anchor } : rest
      const next = at < 0 ? [...list, own] : list.map((t, i) => (i === at ? own : t))
      setThreads(next)
      // A thread new to the list is one the reviewer just started (A, n): it is what they are on now.
      if (at < 0) foldAllBut(thread.id)
      clampHighlight(next)
    },
    /** Whether any thread has a pending row (opencode queued or working, riff thinking or answering), which keeps its spinner turning. */
    pending: () => streaming().size > 0 || threads().some((thread) => thread.state === "queued" || thread.state === "working"),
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
      foldsBeforeNew = null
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
      foldsBeforeNew = null
      setThreads([])
      setOpen(false)
      setHighlightedIndex(0)
      pickers.clear()
      setComposing(null)
      setLinkedSession(null)
      setStreamingMap(new Map())
      setOpenShelves(new Set<string>())
      setToggledThreads(new Set<string>())
      setOpenOnly(false)
      setFilterText("")
      setFilterInput(false)
    },
  }
}
