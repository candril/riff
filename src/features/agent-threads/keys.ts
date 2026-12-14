/**
 * The agent panel's keys (spec 121). `agentThreads.toggle` opens and
 * closes it from the palette. Ctrl-r, the chat's key, opens it on the
 * thread about the PR instead (pr-thread.ts), the chat column's place on
 * a PR; the chat's reach layer takes the key and hands it over, so it
 * keeps the chat's rank above chords and modals. While the panel has
 * focus it owns the keyboard as the human panel does: `j`/`k` walk the
 * threads, `r` replies to the highlighted one, `x` resolves it or, on a
 * resolved one, opens it again, Enter opens or closes a shelf of resolved
 * threads, `n` starts a thread on the PR as a whole, `q` and Esc close it,
 * and Ctrl-h goes back to the diff. Every other Ctrl key passes, so the
 * palette, Ctrl-r and Ctrl-t, which opens the human panel in its place,
 * still reach it. Nothing is right of the panel on a PR: the chat column
 * is local reviews' alone. A thread on a line or a range is started from the diff
 * with `c`, which writes in whichever thread panel is open.
 *
 * While the composer is open it holds every key: Enter sends, Esc drops
 * the message, and Tab completes `@opencode` once a session is linked.
 */

import type { KeyEvent } from "@opentui/core"
import type { RiffKeymap } from "../../app/keymap"
import { anyModifiers, without } from "../../app/key-variants"
import { registerAtPickerLayer, type InputPicker } from "../../app/at-picker-keys"
import type { ComposerHandle } from "../../app/island-composer"
import { closeInlineCommentOverlay, focusLeft, type AppState } from "../../state"
import { getFilteredMentionCandidates } from "../../components/thread-panel-picker"
import { detectAtTrigger, MENTION_QUERY_CHARS } from "../../utils/mentions"
import type { ToastState } from "../toast/state"
import { agentShelfAtStop, agentThreadAtStop } from "./adapter"
import { noDispatch, setAgentThreadResolved, sendAgentMessage, type AgentThreadDispatch } from "./compose"
import type { AgentThreadsState } from "./state"

export interface AgentThreadsKeyDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  render: () => void
  agentThreads: AgentThreadsState
  /** The agent panel's own textarea; without it the panel only reads. */
  composer?: ComposerHandle
  dispatch?: AgentThreadDispatch
  toast?: Pick<ToastState, "show">
}

/** What the `@opencode` completion offers: the session alone, and only once one is linked. */
export function opencodeCandidates(agentThreads: Pick<AgentThreadsState, "linkedSession">): string[] {
  return agentThreads.linkedSession() !== null ? ["opencode"] : []
}

export const AGENT_THREADS_TOGGLE = "agentThreads.toggle"

/** Ctrl-h is the panel's own; terminals deliver bare Ctrl-h as backspace. */
function passesThrough(key: KeyEvent): boolean {
  return key.ctrl && key.name !== "h"
}

/** Open the agent panel in the thread column, focused, or close it. Agent threads are a PR's alone. */
export function toggleAgentThreads(deps: AgentThreadsKeyDeps): void {
  const { agentThreads } = deps
  if (agentThreads.open()) {
    agentThreads.hide()
    deps.setState((s) => (s.focusedPanel === "agent-threads" ? { ...s, focusedPanel: "diff" } : s))
  } else {
    if (deps.getState().appMode !== "pr") return
    // One thread panel at a time: they share a column.
    deps.setState((s) => {
      const closed = s.inlineCommentOverlay.open ? closeInlineCommentOverlay(s) : s
      return { ...closed, focusedPanel: "agent-threads" }
    })
    agentThreads.show()
  }
  deps.render()
}

export function registerAgentThreadsKeys(riffKeymap: RiffKeymap, deps: AgentThreadsKeyDeps): () => void {
  const focused = () => deps.agentThreads.open() && deps.getState().focusedPanel === "agent-threads"
  const composing = () => focused() && deps.agentThreads.composing() !== null && deps.composer !== undefined
  const captured = riffKeymap.capture((key) => focused() && !composing() && !passesThrough(key))
  const command = (name: string, title: string, run: () => void) => ({
    name: `agentThreads.${name}`,
    title,
    category: "Agent threads",
    palette: false as const,
    run,
  })
  const move = (update: (s: AppState) => AppState) => () => {
    deps.setState(update)
    deps.render()
  }
  const highlighted = () => agentThreadAtStop(deps.agentThreads.threads(), deps.agentThreads.highlightedIndex(), deps.agentThreads.view())

  // Enabled everywhere, for the key it will get; the palette runs it regardless.
  const unregisterToggle = riffKeymap.keymap.registerLayer({
    commands: [command("toggle", "Open or close the agent threads", () => toggleAgentThreads(deps))],
    bindings: [],
  })

  const unregisterPanel = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds(),
    commands: [
      command("down", "Next thread", () => {
        deps.agentThreads.move(1)
        deps.render()
      }),
      command("up", "Previous thread", () => {
        deps.agentThreads.move(-1)
        deps.render()
      }),
      command("close", "Close the agent threads", () => toggleAgentThreads(deps)),
      command("reply", "Reply in the thread", () => {
        const thread = highlighted()
        if (!thread || !deps.composer) return
        deps.agentThreads.compose({ kind: "reply", threadId: thread.id })
        deps.render()
      }),
      command("newOnPr", "Start a thread on the PR", () => {
        if (!deps.composer) return
        deps.agentThreads.compose({ kind: "new", anchor: null })
        deps.render()
      }),
      command("resolve", "Resolve the thread, or open a resolved one again", () => {
        const thread = highlighted()
        if (!thread) return
        void setAgentThreadResolved({ source: deps.getState().source, agentThreads: deps.agentThreads }, thread, !thread.resolved).then(
          () => deps.render(),
          (error: unknown) => failed(deps, error)
        )
      }),
      command("shelf", "Open or close the resolved threads", () => {
        const { agentThreads } = deps
        const shelf = agentShelfAtStop(agentThreads.threads(), agentThreads.highlightedIndex(), agentThreads.view())
        if (shelf === null) return
        agentThreads.toggleShelf(shelf)
        deps.render()
      }),
      command("focusDiff", "Back to the diff", move((s) => focusLeft(s, true))),
    ],
    bindings: [
      ...without(["ctrl"], anyModifiers("j", "agentThreads.down")),
      ...without(["ctrl"], anyModifiers("down", "agentThreads.down")),
      ...without(["ctrl"], anyModifiers("k", "agentThreads.up")),
      ...without(["ctrl"], anyModifiers("up", "agentThreads.up")),
      ...anyModifiers("escape", "agentThreads.close"),
      ...without(["ctrl"], anyModifiers("q", "agentThreads.close")),
      ...without(["ctrl", "shift"], anyModifiers("r", "agentThreads.reply")),
      ...without(["ctrl", "shift"], anyModifiers("n", "agentThreads.newOnPr")),
      ...without(["ctrl", "shift"], anyModifiers("x", "agentThreads.resolve")),
      ...without(["ctrl", "shift", "meta"], anyModifiers("return", "agentThreads.shelf")),
      ...without(["ctrl", "shift", "meta"], anyModifiers("enter", "agentThreads.shelf")),
      ...anyModifiers("backspace", "agentThreads.focusDiff"),
      ...anyModifiers("ctrl+h", "agentThreads.focusDiff"),
    ],
  })
  const unregisterComposer = registerAgentComposerKeys(riffKeymap, deps, composing)
  return () => {
    captured()
    unregisterToggle()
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
  deps.agentThreads.stopComposing()
  deps.render()
  return sendAgentMessage(
    { source: deps.getState().source, agentThreads: deps.agentThreads, dispatch: deps.dispatch ?? noDispatch },
    composing,
    text
  ).then(
    () => deps.render(),
    (error: unknown) => failed(deps, error)
  )
}

function opencodePicker(deps: AgentThreadsKeyDeps): InputPicker {
  const { agentThreads } = deps
  const matches = () => getFilteredMentionCandidates(opencodeCandidates(agentThreads), agentThreads.mention()?.query ?? "")
  return {
    open: () => agentThreads.mention() !== null && matches().length > 0,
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
      const chosen = open && matches()[Math.min(open.selectedIndex, matches().length - 1)]
      if (!open || !chosen || !deps.composer) return
      deps.composer.replaceRange(open.atOffset, deps.composer.cursorOffset(), `@${chosen} `)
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
    prefix: "agentThreads.composer.opencode",
    category: "Agent threads",
    holds: captured.holds,
    picker: opencodePicker(deps),
  })
  return () => {
    captured()
    unregisterLayer()
    unregisterPicker()
  }
}

/**
 * What the agent composer's textarea reports on every change: an `@` being
 * typed opens the `@opencode` completion, but only once a session is
 * linked and only while what is typed could still be its name.
 */
export function agentComposerActivity(agentThreads: AgentThreadsState, render: () => void) {
  return (text: string, cursorOffset: number) => {
    const trigger = agentThreads.composing() ? detectAtTrigger(text, cursorOffset, MENTION_QUERY_CHARS) : null
    const offered = trigger !== null && opencodeCandidates(agentThreads).some((name) => name.startsWith(trigger.query.toLowerCase()))
    agentThreads.setMention(offered ? trigger : null)
    render()
  }
}
