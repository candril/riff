/**
 * The chat's keys (spec 102): Ctrl-r walks into and out of the chat from
 * every view, and while the chat has focus every key stops here, so nothing
 * typed into it reaches the diff, the tree or the threads.
 */

import type { KeyEvent, TextareaRenderable } from "@opentui/core"
import type { RiffKeymap } from "../../app/keymap"
import { anyModifiers, without } from "../../app/key-variants"
import { composerOpen } from "../../app/diff-focus"
import { focusLeft, focusRight, promptOpen, type AppState, type PromptPickers } from "../../state"
import type { VimCursorState } from "../../vim-diff/types"
import type { SearchState } from "../../vim-diff/search-state"
import { isVisualMode } from "../../vim-diff/cursor-state"
import { registerAtPickerLayer } from "../../app/at-picker-keys"
import { attachOnScreen } from "./attach"
import type { ChatAtPicker } from "./at-picker"
import type { ChatState } from "./state"
import type { ChatColumnState } from "./column-state"
import { toggleChat } from "./toggle"
import type { PrCommentInputState } from "../pr-info-panel/comment-input-state"

/** The prompts the chat stands aside for that AppState does not hold. */
export interface ChatAsideInputs extends PromptPickers {
  prCommentInput: Pick<PrCommentInputState, "isOpen">
}

/** What decides whether the chat's reach takes a key: the prompts it stands aside for, and whether its column is open. */
export interface ChatReachInputs extends ChatAsideInputs {
  chat: { column: Pick<ChatColumnState, "open"> }
}

export interface ChatKeyDeps extends ChatReachInputs {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  render: () => void
  getVimState: () => VimCursorState
  getSearchState: () => SearchState
  chat: { state: ChatState; column: ChatColumnState; input: () => TextareaRenderable | null; atPicker: ChatAtPicker }
  /** The question as saved in $EDITOR, or null when the editor was quit without saving. */
  openQuestionInEditor: (current: string) => Promise<string | null>
  /** Where Ctrl-r goes instead of the column: on a PR, the agent panel's thread on the PR (spec 121). */
  prThread?: { takesChatKey: () => boolean; toggle: () => void }
}

const isNewConversation = (key: KeyEvent) => key.ctrl && key.name === "n"

/**
 * A composer or a one-line prompt keeps its keys, Ctrl-r included: the
 * chat taking focus from under it would strand what is being typed there.
 */
export function chatStandsAside(state: AppState, searchActive: boolean, inputs: ChatAsideInputs): boolean {
  return composerOpen(state) || promptOpen(state, inputs) || searchActive || inputs.prCommentInput.isOpen()
}

/**
 * Whether the chat's reach takes `key` from outside the chat: Ctrl-r, and
 * Ctrl-l from the thread panel with the chat open. A modal the chat outranks
 * lets these through, since its capture would otherwise make the reach
 * stand aside.
 */
export function chatReaches(
  key: Pick<KeyEvent, "name" | "ctrl">,
  state: AppState,
  searchActive: boolean,
  inputs: ChatReachInputs
): boolean {
  if (!key.ctrl || chatStandsAside(state, searchActive, inputs)) return false
  if (key.name === "r") return true
  return key.name === "l" && state.focusedPanel === "comments" && inputs.chat.column.open()
}

export function registerChatKeys(riffKeymap: RiffKeymap, deps: ChatKeyDeps): () => void {
  const { chat } = deps
  const standsAside = () => chatStandsAside(deps.getState(), deps.getSearchState().active, deps)
  const focused = () => {
    const state = deps.getState()
    return chat.column.open() && state.focusedPanel === "chat" && !standsAside()
  }
  // No preventDefault in the rest: the focused textarea types every key the
  // chat does not bind, and runs only after riff's key handler leaves it.
  const captured = riffKeymap.capture(focused, (key) => {
    if (!isNewConversation(key)) chat.state.cancelNewConversation()
  })
  const move = (to: (s: AppState) => AppState) => {
    deps.setState(to)
    deps.render()
  }
  // Ctrl-n confirms a pending "start over?"; the other keys the chat
  // types or acts on decline it.
  const command = (name: string, title: string, run: () => void, cancels = true) => ({
    name: `chat.${name}`,
    title,
    category: "Chat",
    palette: false,
    run: () => {
      if (cancels) chat.state.cancelNewConversation()
      run()
    },
  })
  const inputText = () => chat.input()?.plainText ?? ""
  const editQuestionInEditor = async () => {
    const edited = await deps.openQuestionInEditor(inputText())
    const input = chat.input()
    if (edited !== null && input) {
      input.setText(edited)
      input.gotoBufferEnd()
    }
    deps.render()
  }

  const unregisterFocused = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds(),
    commands: [
      command("send", "Ask the agent", () => {
        // A question that did not go keeps its text, so a mistyped @path is fixed rather than retyped.
        if (chat.state.send(inputText())) {
          chat.input()?.clear()
          chat.atPicker.close()
        }
      }),
      command("newLine", "Break the line", () => chat.input()?.newLine()),
      command("editor", "Edit the question in $EDITOR", () => void editQuestionInEditor()),
      command("expand", "Widen the chat, or narrow it back", () => {
        chat.column.toggleExpanded()
        deps.render()
      }),
      command("escape", "Stop the answer, or back to the diff", () => {
        if (chat.state.status() === "answering") chat.state.interrupt()
        else move((s) => ({ ...s, focusedPanel: "diff" }))
      }),
      command(
        "newConversation",
        "Start a new conversation",
        () => {
          chat.state.newConversation()
          chat.atPicker.close()
        },
        false,
      ),
      // The chat is the last panel on the right, so Ctrl-l has nowhere to go;
      // a no-op is no answer to "start over?" either.
      command("right", "Stay in the chat", () => {}, false),
    ],
    bindings: [
      ...without(["shift", "meta"], anyModifiers("return", "chat.send")),
      // The parser calls the key "return", but the keymap matches an event
      // named "enter" as a different key, and Enter sends under either name.
      ...without(["shift", "meta"], anyModifiers("enter", "chat.send")),
      // Ctrl-j is a line feed on the wire; the kitty protocol reports it as itself.
      ...anyModifiers("linefeed", "chat.newLine"),
      ...anyModifiers("ctrl+j", "chat.newLine"),
      // Only a terminal that reports modifiers on Enter (kitty) tells Shift-Enter apart; the textarea alone ignores it.
      ...anyModifiers("shift+return", "chat.newLine"),
      ...anyModifiers("shift+enter", "chat.newLine"),
      ...anyModifiers("ctrl+g", "chat.editor"),
      // Riff's widen key on every column; the textarea's end-of-line goes for it.
      ...anyModifiers("ctrl+e", "chat.expand"),
      ...anyModifiers("escape", "chat.escape"),
      ...anyModifiers("ctrl+n", "chat.newConversation"),
      ...anyModifiers("ctrl+l", "chat.right"),
    ],
  })
  // Ctrl-h and backspace are one key on most terminals: it deletes while
  // there is text, and walks once there is none.
  const unregisterEmpty = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds() && inputText() === "",
    commands: [command("walkLeft", "Walk left out of the chat", () => move(focusLeft))],
    bindings: anyModifiers("backspace", "chat.walkLeft"),
  })
  // After the chat's own layers, so while the picker is up Esc closes it
  // rather than stopping an answer, and Ctrl-n moves rather than starting over.
  const unregisterAtPicker = registerAtPickerLayer(riffKeymap, {
    prefix: "chat.at",
    category: "Chat",
    holds: captured.holds,
    picker: chat.atPicker,
    onKey: () => chat.state.cancelNewConversation(),
  })
  // The keys that reach the chat from elsewhere, and Ctrl-r back out of it,
  // but never from under a modal that outranks the chat, which keeps the
  // keys it holds.
  const unregisterReach = riffKeymap.keymap.registerLayer({
    enabled: () => !standsAside() && (!riffKeymap.held() || captured.holds()),
    commands: [
      command(
        "toggle",
        "Open or close the chat",
        () => {
          if (deps.prThread?.takesChatKey()) return deps.prThread.toggle()
          const state = deps.getState()
          const fromDiff = state.focusedPanel === "diff" && state.viewMode === "diff"
          const onLine = fromDiff && chat.state.position()?.line !== undefined
          const next = toggleChat(state, chat.column)
          move(() => next)
          if (fromDiff) attachOnScreen(chat.input(), isVisualMode(deps.getVimState()), onLine)
        },
        false,
      ),
      {
        // The thread panel swallows the keys it does not know, so the step from it to the chat is taken here.
        ...command("fromThreads", "Step from the threads to the chat", () => move((s) => focusRight(s, chat.column.open())), false),
        enabled: () => deps.getState().focusedPanel === "comments" && chat.column.open(),
      },
    ],
    bindings: [...anyModifiers("ctrl+r", "chat.toggle"), ...anyModifiers("ctrl+l", "chat.fromThreads")],
  })
  return () => {
    captured()
    unregisterFocused()
    unregisterEmpty()
    unregisterAtPicker()
    unregisterReach()
  }
}
