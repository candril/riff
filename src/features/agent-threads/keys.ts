/**
 * The agent panel's keys (spec 121). `agentThreads.toggle` opens and
 * closes it from the palette. Ctrl-r, the chat's key on a PR, does what
 * Ctrl-t does for the human panel (`agentThreadsKey`): from anywhere it
 * opens the panel focused on the thread at the diff cursor, and from
 * inside the panel it closes it. The chat's reach layer takes the key and
 * hands it over, so it keeps the chat's rank above chords and modals.
 *
 * While the panel has focus it owns the keyboard with the human panel's
 * keys and their meanings (view-keys.ts): `j`/`k` walk the rows, the
 * diff's cursor along, `J`/`K`/Ctrl-n the threads, `gg`/`G` the ends,
 * Ctrl-d/Ctrl-u half a page, `za` folds a thread or opens a shelf, Enter
 * goes to the thread's line, `x` resolves or reopens, `H` shows open
 * threads only (kept with the review), `/` filters them as the human
 * panel's does, Ctrl-e widens the column, `o` opens the file, `Y` copies
 * the message, `gx`/`gX` its links, `g?` the keymap, `q` and Esc close,
 * Ctrl-h goes back to the diff. `n` starts a thread on the PR and `r`
 * replies; a thread on a line is started from the diff with `A`
 * (start.ts). Every other Ctrl key passes, so the palette, Ctrl-r and
 * Ctrl-t, which opens the human panel in its place, still reach it.
 *
 * While the composer is open it holds every key: Enter sends, Esc drops
 * the message, and an `@` opens the chat's attach picker (spec 102) with
 * `@opencode`, once a session is linked, and the change's paths. A path
 * stays in the message as typed and is expanded as it is sent (attach.ts);
 * one that names nothing keeps the message in the composer.
 */

import type { KeyEvent } from "@opentui/core"
import type { RiffKeymap } from "../../app/keymap"
import { anyModifiers, without } from "../../app/key-variants"
import { registerAtPickerLayer, type InputPicker } from "../../app/at-picker-keys"
import type { ComposerHandle } from "../../app/island-composer"
import { closeInlineCommentOverlay, focusLeft, type AppState } from "../../state"
import { filterAtCandidates, clampSelection } from "../../components/at-picker"
import { detectAtTrigger } from "../../utils/mentions"
import type { Expanded } from "../chat/references"
import { ATTACH_QUERY_CHARS } from "../chat/at-picker"
import { agentAtCandidates } from "./attach"
import type { ToastState } from "../toast/state"
import { agentMessageId, agentPanelStops, agentShelfAtStop, agentStopAt, agentThreadAtStop, agentThreadOnLine, agentThreadStops, isPendingRow } from "./adapter"
import { entrySpans, halfPageEntry, UNLAID } from "../inline-comment-overlay/motions"
import { gutterWidths } from "../../components/thread-rows-estimate"
import type { Comment } from "../../types"
import { noDispatch, setAgentThreadResolved, sendAgentMessage, type AgentThreadDispatch } from "./compose"
import type { AgentThreadsState } from "./state"
import { saveAgentOpenOnly, type SaveAgentOpenOnly } from "./panel-filters"

export interface AgentThreadsKeyDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  render: () => void
  agentThreads: AgentThreadsState
  /** The agent panel's own textarea; without it the panel only reads. */
  composer?: ComposerHandle
  dispatch?: AgentThreadDispatch
  toast?: Pick<ToastState, "show">
  /** A message's `@` tokens expanded from the diff cursor as it is now; none attached without it. */
  attach?: (text: string) => Expanded
  /** The diff's cursor on the line a stop is anchored to, as the human panel's j/k move it; the panel follows nothing without it. */
  goTo?: (stop: Comment) => void
  /** The line under the diff cursor, which the panel opens on as Ctrl-t opens the human one. */
  cursorLine?: () => { filename: string; line: number; side: "LEFT" | "RIGHT" } | null
  /** Scrolls the panel a row while the highlighted message runs past that edge; false when j/k should move instead. */
  scroll?: (delta: 1 | -1) => boolean
  /** The panel's text columns and its rows, which Ctrl-d and Ctrl-u count half a page in. */
  geometry?: () => { textWidth: number; viewportRows: number }
  /** `Y`: the highlighted message's text to the clipboard. */
  copyText?: (text: string) => void
  /** `o`: the file in $EDITOR at the line, as the human panel's `o` opens a comment's. */
  openInEditor?: (filename: string, line: number) => void
  /** `g?`: the keymap. */
  toggleHelp?: () => void
  /** `gx` opens a link in the thread's messages, the highlighted one first; `gX` copies it. */
  openLinks?: (messages: Array<{ title: string; text: string }>, action: "open" | "copy") => void
  /** Where `H` is remembered with the review (panel-filters.ts); kept for the session alone without it. */
  savePanelFilters?: SaveAgentOpenOnly
  /** `/` and its prompt, routed as every surface's filter is (view-filter.ts); the panel has no filter without it. */
  filter?: { start: () => void; commit: () => void; clear: () => void }
}

export const AGENT_THREADS_TOGGLE = "agentThreads.toggle"

/** The commands that are a chord's second key, which read the armed chord before anything drops it. */
const SETTLES_CHORD = new Set(["fold", "armG", "resolve", "help", "copyLink"])

/** How long a `z` waits for its `a`, as the human panel's does. */
const CHORD_TIMEOUT_MS = 500

/**
 * Ctrl-h, Ctrl-n, Ctrl-j/k, Ctrl-d/u and Ctrl-e are the panel's own, as on the human panel; terminals deliver bare Ctrl-h as backspace.
 * The filter prompt keeps every key, as the human panel's does.
 */
function passesThrough(key: KeyEvent, filtering: boolean): boolean {
  return !filtering && key.ctrl && !["h", "n", "j", "k", "d", "u", "e"].includes(key.name)
}

/**
 * The agent panel in the thread column, focused, on the thread at the diff
 * cursor drawn open, as Ctrl-t opens the human panel. Agent threads are a
 * PR's alone.
 */
export function openAgentThreads(deps: AgentThreadsKeyDeps): void {
  const { agentThreads } = deps
  if (deps.getState().appMode !== "pr") return
  // One thread panel at a time: they share a column.
  deps.setState((s) => {
    const closed = s.inlineCommentOverlay.open ? closeInlineCommentOverlay(s) : s
    return { ...closed, focusedPanel: "agent-threads" }
  })
  agentThreads.show()
  const line = deps.cursorLine?.()
  const thread = line ? agentThreadOnLine(agentThreads.threads(), line) : null
  if (thread) agentThreads.openOn(thread.id)
  deps.render()
}

function closeAgentThreads(deps: AgentThreadsKeyDeps): void {
  deps.agentThreads.hide()
  deps.setState((s) => (s.focusedPanel === "agent-threads" ? { ...s, focusedPanel: "diff" } : s))
  deps.render()
}

/** The palette's Toggle Agent Threads. */
export function toggleAgentThreads(deps: AgentThreadsKeyDeps): void {
  if (deps.agentThreads.open()) closeAgentThreads(deps)
  else openAgentThreads(deps)
}

/**
 * Ctrl-r on a PR, as Ctrl-t is the human panel's: from anywhere else it
 * opens the agent panel focused, and from inside the panel it closes it.
 */
export function agentThreadsKey(deps: AgentThreadsKeyDeps): void {
  if (deps.agentThreads.open() && deps.getState().focusedPanel === "agent-threads") closeAgentThreads(deps)
  else openAgentThreads(deps)
}

export function registerAgentThreadsKeys(riffKeymap: RiffKeymap, deps: AgentThreadsKeyDeps): () => void {
  const focused = () => deps.agentThreads.open() && deps.getState().focusedPanel === "agent-threads"
  const composing = () => focused() && deps.agentThreads.composing() !== null && deps.composer !== undefined
  const filtering = () => deps.agentThreads.filterInput()
  const captured = riffKeymap.capture((key) => focused() && !composing() && !passesThrough(key, filtering()))
  // `za` and `gg` as the human panel has them (view-chords.ts): the first key arms the chord for a while, and any other breaks it off.
  const armed: { key: "z" | "g"; at: number } = { key: "z", at: -Infinity }
  const completes = (first: "z" | "g") => {
    const done = armed.key === first && Date.now() - armed.at <= CHORD_TIMEOUT_MS
    armed.at = -Infinity
    return done
  }
  const command = (name: string, title: string, run: () => void) => ({
    name: `agentThreads.${name}`,
    title,
    category: "Agent threads",
    palette: false as const,
    run: () => {
      // The chords' second keys settle the chord themselves.
      if (!SETTLES_CHORD.has(name)) armed.at = -Infinity
      run()
    },
  })
  // `x` and `X` after a `g` are the links, as on the human panel; `x` alone resolves.
  const gOr = (second: () => void, alone: () => void) => () => (completes("g") ? second() : alone())
  const move = (update: (s: AppState) => AppState) => () => {
    deps.setState(update)
    deps.render()
  }
  const { agentThreads } = deps
  const highlighted = () => agentThreadAtStop(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
  const shelfHighlighted = () => agentShelfAtStop(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
  // As the human panel's j/k do: the diff's cursor goes to the line of what is highlighted. A thread on the PR is on no line.
  const syncCursor = () => {
    const stop = agentStopAt(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
    if (stop && !stop.shelf && stop.filename !== "") deps.goTo?.(stop)
  }
  const highlightAndSync = (index: number) => {
    agentThreads.highlight(index)
    syncCursor()
    deps.render()
  }
  // Counted in drawn rows, as the human panel's Ctrl-d and Ctrl-u are; each row's height is guessed from its text.
  const halfPage = (direction: 1 | -1) => {
    const geometry = deps.geometry?.()
    if (!geometry) return
    const order = agentPanelStops(agentThreads.threads(), agentThreads.view())
    const spans = entrySpans(order, UNLAID, geometry.textWidth, gutterWidths(order))
    highlightAndSync(halfPageEntry(spans, agentThreads.highlightedIndex(), direction, geometry.viewportRows))
  }
  const openLinks = (action: "open" | "copy") => {
    const thread = highlighted()
    if (!thread || !deps.openLinks) return
    const at = agentStopAt(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
    const messages = thread.messages.map((message, i) => ({ id: agentMessageId(thread.id, i), title: `@${message.author}`, text: message.body }))
    const first = messages.findIndex((message) => message.id === at?.id)
    const ordered = first > 0 ? [messages[first]!, ...messages.filter((_, i) => i !== first)] : messages
    deps.openLinks(ordered.map(({ title, text }) => ({ title, text })), action)
  }

  // Enabled everywhere, for the key it will get; the palette runs it regardless.
  const unregisterToggle = riffKeymap.keymap.registerLayer({
    commands: [command("toggle", "Open or close the agent threads", () => toggleAgentThreads(deps))],
    bindings: [],
  })

  // Above the panel's keys while the prompt is up: its field types every key but these.
  const unregisterFilter = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds() && filtering(),
    commands: [
      command("filterClose", "Drop the filter", () => {
        deps.filter?.clear()
        deps.render()
      }),
      command("filterCommit", "Keep the filter", () => {
        deps.filter?.commit()
        deps.render()
      }),
    ],
    bindings: [
      ...anyModifiers("escape", "agentThreads.filterClose"),
      ...anyModifiers("return", "agentThreads.filterCommit"),
      ...anyModifiers("enter", "agentThreads.filterCommit"),
    ],
  })

  const unregisterPanel = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds() && !filtering(),
    commands: [
      command("down", "Next row", () => {
        if (!deps.scroll?.(1)) {
          agentThreads.move(1)
          syncCursor()
        }
        deps.render()
      }),
      command("up", "Previous row", () => {
        if (!deps.scroll?.(-1)) {
          agentThreads.move(-1)
          syncCursor()
        }
        deps.render()
      }),
      command("nextThread", "Next thread", () => {
        agentThreads.moveThread(1)
        syncCursor()
        deps.render()
      }),
      command("previousThread", "Previous thread", () => {
        agentThreads.moveThread(-1)
        syncCursor()
        deps.render()
      }),
      command("end", "Last row", () => highlightAndSync(agentThreadStops(agentThreads.threads(), agentThreads.view()) - 1)),
      command("armG", "Start a g chord", () => {
        if (completes("g")) highlightAndSync(0)
        else Object.assign(armed, { key: "g", at: Date.now() })
      }),
      command("armZ", "Start a z chord", () => {
        Object.assign(armed, { key: "z", at: Date.now() })
      }),
      command("fold", "Fold or unfold the thread, or open or close a shelf", () => {
        if (!completes("z")) return
        const shelf = shelfHighlighted()
        if (shelf !== null) agentThreads.toggleShelf(shelf)
        else {
          const thread = highlighted()
          if (!thread) return
          agentThreads.toggleFold(thread.id)
        }
        deps.render()
      }),
      command("goToCode", "Go to the thread's line, or open or close a shelf", () => {
        const shelf = shelfHighlighted()
        if (shelf !== null) {
          agentThreads.toggleShelf(shelf)
          deps.render()
          return
        }
        const stop = agentStopAt(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
        // A thread on the PR is on no line, and stays where it is.
        if (!stop || stop.filename === "") return
        deps.goTo?.(stop)
        deps.setState((s) => ({ ...s, focusedPanel: "diff" }))
        deps.render()
      }),
      command("close", "Close the agent threads", () => toggleAgentThreads(deps)),
      command("reply", "Reply in the thread", () => {
        const thread = highlighted()
        if (!thread || !deps.composer) return
        agentThreads.compose({ kind: "reply", threadId: thread.id })
        deps.render()
      }),
      // A thread on a line is started from the diff (start.ts); the panel's own is about the PR.
      command("newOnPr", "Start a thread on the PR", () => {
        if (!deps.composer) return
        agentThreads.compose({ kind: "new", anchor: null })
        deps.render()
      }),
      command("resolve", "Resolve the thread, or open a resolved one again", gOr(() => openLinks("open"), () => {
        const thread = highlighted()
        if (!thread) return
        // As on the human panel: the thread takes its new default fold, folded resolved and open when reopened.
        agentThreads.clearFold(thread.id)
        void setAgentThreadResolved({ source: deps.getState().source, agentThreads }, thread, !thread.resolved).then(
          () => deps.render(),
          (error: unknown) => failed(deps, error)
        )
      })),
      command("copyLink", "Copy a link in the thread", gOr(() => openLinks("copy"), () => {})),
      command("help", "Show the keymap", () => {
        if (completes("g")) deps.toggleHelp?.()
      }),
      command("halfDown", "Down half a page", () => halfPage(1)),
      command("halfUp", "Up half a page", () => halfPage(-1)),
      command("expand", "Widen or narrow the panel", move((s) => ({ ...s, inlineCommentOverlay: { ...s.inlineCommentOverlay, expanded: !s.inlineCommentOverlay.expanded } }))),
      command("openOnly", "Show open threads only", () => {
        agentThreads.toggleOpenOnly()
        if (deps.savePanelFilters) saveAgentOpenOnly(deps.getState().source, agentThreads.openOnly(), deps.savePanelFilters)
        deps.render()
      }),
      command("filter", "Filter the threads", () => {
        if (!deps.filter) return
        deps.filter.start()
        deps.render()
      }),
      command("copyBody", "Copy the message's text", () => {
        const stop = agentStopAt(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
        if (stop && !stop.shelf && !isPendingRow(stop.id)) deps.copyText?.(stop.body)
      }),
      command("openInEditor", "Open the file in $EDITOR", () => {
        const thread = highlighted()
        if (thread?.anchor) deps.openInEditor?.(thread.anchor.filename, thread.anchor.line)
      }),
      command("focusDiff", "Back to the diff", move((s) => focusLeft(s, true))),
    ],
    bindings: [
      ...without(["shift"], anyModifiers("j", "agentThreads.down")),
      ...without(["shift"], anyModifiers("down", "agentThreads.down")),
      ...without(["shift"], anyModifiers("k", "agentThreads.up")),
      ...without(["shift"], anyModifiers("up", "agentThreads.up")),
      ...anyModifiers("shift+j", "agentThreads.nextThread"),
      ...anyModifiers("shift+down", "agentThreads.nextThread"),
      ...anyModifiers("ctrl+n", "agentThreads.nextThread"),
      ...anyModifiers("shift+k", "agentThreads.previousThread"),
      ...anyModifiers("shift+up", "agentThreads.previousThread"),
      ...without(["ctrl"], anyModifiers("shift+g", "agentThreads.end")),
      ...without(["ctrl", "shift"], anyModifiers("g", "agentThreads.armG")),
      ...without(["ctrl", "shift"], anyModifiers("z", "agentThreads.armZ")),
      ...without(["ctrl", "shift"], anyModifiers("a", "agentThreads.fold")),
      ...anyModifiers("return", "agentThreads.goToCode"),
      ...anyModifiers("enter", "agentThreads.goToCode"),
      ...anyModifiers("escape", "agentThreads.close"),
      ...without(["ctrl", "shift", "meta"], anyModifiers("q", "agentThreads.close")),
      ...without(["shift"], anyModifiers("r", "agentThreads.reply")),
      ...without(["ctrl", "shift"], anyModifiers("n", "agentThreads.newOnPr")),
      ...without(["shift"], anyModifiers("x", "agentThreads.resolve")),
      ...anyModifiers("shift+x", "agentThreads.copyLink"),
      ...anyModifiers("?", "agentThreads.help"),
      ...anyModifiers("shift+?", "agentThreads.help"),
      ...anyModifiers("ctrl+d", "agentThreads.halfDown"),
      ...anyModifiers("ctrl+u", "agentThreads.halfUp"),
      ...anyModifiers("ctrl+e", "agentThreads.expand"),
      ...without(["ctrl", "meta"], anyModifiers("shift+h", "agentThreads.openOnly")),
      ...without(["ctrl"], anyModifiers("/", "agentThreads.filter")),
      ...without(["ctrl"], anyModifiers("shift+y", "agentThreads.copyBody")),
      ...without(["ctrl", "shift"], anyModifiers("o", "agentThreads.openInEditor")),
      ...anyModifiers("backspace", "agentThreads.focusDiff"),
      ...anyModifiers("ctrl+h", "agentThreads.focusDiff"),
    ],
  })
  const unregisterComposer = registerAgentComposerKeys(riffKeymap, deps, composing)
  return () => {
    captured()
    unregisterToggle()
    unregisterFilter()
    unregisterPanel()
    unregisterComposer()
  }
}

function failed(deps: AgentThreadsKeyDeps, error: unknown): void {
  deps.toast?.show(`Agent thread not saved: ${error instanceof Error ? error.message : String(error)}`, "error")
  deps.render()
}

/** Enter sends what is typed: stored first, then handed on (compose.ts). The composer closes at once, as the comment composer's does. */
export function sendComposed(deps: AgentThreadsKeyDeps): Promise<unknown> {
  const composing = deps.agentThreads.composing()
  const text = deps.composer?.value() ?? ""
  if (!composing) return Promise.resolve()
  if (!text.trim()) return Promise.resolve()
  const expanded = deps.attach?.(text) ?? { attachments: [] }
  // As the chat does: a message that did not go keeps its text, so a mistyped @path is fixed rather than retyped.
  if ("error" in expanded) {
    deps.toast?.show(expanded.error, "error")
    deps.render()
    return Promise.resolve()
  }
  deps.agentThreads.stopComposing()
  deps.render()
  return sendAgentMessage(
    { source: deps.getState().source, agentThreads: deps.agentThreads, dispatch: deps.dispatch ?? noDispatch },
    composing,
    text,
    expanded.attachments
  ).then(
    () => deps.render(),
    (error: unknown) => failed(deps, error)
  )
}

function attachPicker(deps: AgentThreadsKeyDeps): InputPicker {
  const { agentThreads } = deps
  const matches = () =>
    filterAtCandidates(
      agentAtCandidates(deps.getState(), agentThreads.linkedSession() !== null),
      agentThreads.mention()?.query ?? "",
      (candidate) => candidate.keys
    )
  return {
    open: () => agentThreads.mention() !== null,
    matches: () => matches().length,
    close: () => {
      agentThreads.setMention(null)
      deps.render()
    },
    move: (delta) => {
      agentThreads.moveMention(delta, matches().length)
      deps.render()
    },
    accept: () => {
      const open = agentThreads.mention()
      const found = matches()
      const chosen = open && found[clampSelection(open.selectedIndex, found.length)]
      if (!open || !chosen || !deps.composer) return
      // The trailing space ends the trigger, so the edit's own activity leaves the picker shut.
      deps.composer.replaceRange(open.atOffset, deps.composer.cursorOffset(), `${chosen.text} `)
      agentThreads.setMention(null)
      deps.render()
    },
  }
}

function registerAgentComposerKeys(riffKeymap: RiffKeymap, deps: AgentThreadsKeyDeps, composing: () => boolean): () => void {
  // No preventDefault on the rest: the focused textarea types every key this layer does not bind.
  const captured = riffKeymap.capture(composing)
  const command = (name: string, title: string, run: () => void) => ({
    name: `agentThreads.composer.${name}`,
    title,
    category: "Agent threads",
    palette: false as const,
    run,
  })
  const unregisterLayer = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds(),
    commands: [
      command("send", "Send the message", () => void sendComposed(deps)),
      command("cancel", "Drop the message", () => {
        deps.agentThreads.stopComposing()
        deps.render()
      }),
    ],
    bindings: [
      // "return" alone: a key named "enter" is the textarea's.
      ...anyModifiers("return", "agentThreads.composer.send"),
      ...anyModifiers("ctrl+s", "agentThreads.composer.send"),
      ...anyModifiers("escape", "agentThreads.composer.cancel"),
    ],
  })
  const unregisterPicker = registerAtPickerLayer(riffKeymap, {
    prefix: "agentThreads.composer.at",
    category: "Agent threads",
    holds: captured.holds,
    picker: attachPicker(deps),
  })
  return () => {
    captured()
    unregisterLayer()
    unregisterPicker()
  }
}

/**
 * What the agent composer's textarea reports on every change: an `@` being
 * typed opens the attach picker, as the chat's does.
 */
export function agentComposerActivity(agentThreads: AgentThreadsState, render: () => void) {
  return (text: string, cursorOffset: number) => {
    const trigger = agentThreads.composing() ? detectAtTrigger(text, cursorOffset, ATTACH_QUERY_CHARS) : null
    agentThreads.setMention(trigger)
    render()
  }
}
