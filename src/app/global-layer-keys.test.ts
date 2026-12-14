import { expect, test } from "bun:test"
import { keymapHarness } from "../testing/keymap-keys"
import { registerGlobalKeys, type GlobalLayerKeyDeps } from "./global-layer-keys"
import { createInitialState, type AppState } from "../state"
import { createToastState } from "../features/toast/state"
import { createCursorState } from "../vim-diff/cursor-state"
import type { DiffFile } from "../utils/diff-parser"
import { createFilePickerState } from "../features/file-picker/state"
import { createOccurrencePickerState } from "../features/occurrence-picker/state"
import { createMarksPickerState } from "../features/marks/picker-state"
import { createCommitPickerState } from "../features/commit-picker/state"
import { createActionMenuState } from "../features/action-menu/state"
import { createJumpListState } from "../features/jumplist/state"
import { createFeedState } from "../features/feed/state"
import { createChatColumnState } from "../features/chat/column-state"

const CTRL_F = "\x06"
const CTRL_P = "\x10"
const CTRL_SHIFT_P = "\x1b[112;6u"

const FILE: DiffFile = { filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, content: "" }

/**
 * The global layer on a real keymap, in front of a leftover that records the
 * names it is handed, with every side effect the layer can reach stubbed.
 */
async function globalKeys(patch: Partial<AppState> = {}, chordPending = false) {
  let state: AppState = { ...createInitialState([], [], "test", ""), ...patch }
  const calls: string[] = []
  const harness = await keymapHarness()
  const filePicker = createFilePickerState()
  const actionMenu = createActionMenuState()
  const toast = createToastState()
  const deps: GlobalLayerKeyDeps = {
    getState: () => state,
    setState: (update) => (state = update(state)),
    render: () => {},
    toast,
    filePicker,
    occurrencePicker: createOccurrencePickerState(),
    marksPicker: createMarksPickerState(),
    commitPicker: createCommitPickerState(),
    actionMenu,
    getVimState: () => createCursorState(),
    setVimState: () => {},
    getLineMapping: () => {
      throw new Error("the line mapping was read")
    },
    getPane: () => null,
    quit: () => void calls.push("quit"),
    addComment: () => void calls.push("addComment"),
    jumpList: createJumpListState(),
    jumpApply: null as never,
    chatColumn: createChatColumnState(),
    agentThreadsOpen: () => false,
    goToBottom: () => void calls.push("goToBottom"),
    openBranchPr: (view) => void calls.push(`openBranchPr:${view}`),
    feed: createFeedState(),
    loadFeed: () => void calls.push("loadFeed"),
    updateFileTreePanel: () => {},
    startListFlash: (surface) => void calls.push(`flash:${surface}`),
    flashTargets: () => [],
    openCommentsOverlay: () => false,
    openCommentsPanelForCursor: () => void calls.push("threads"),
    closeSidePanel: () => (calls.push("closeSidePanel"), false),
    chord: { chordPending: () => chordPending },
  }
  registerGlobalKeys(harness.riffKeymap, deps)
  return { ...harness, state: () => state, filePicker, actionMenu, toast, calls }
}

test("Ctrl-f opens the file picker and prevents the key, so the picker's field does not type it", async () => {
  const keys = await globalKeys({ files: [FILE] })
  const key = keys.press(CTRL_F)
  expect(keys.filePicker.open()).toBe(true)
  expect(key.defaultPrevented).toBe(true)
  expect(keys.leftKeys).toEqual([])
})

test("Ctrl-f with no files is declined, unprevented, and reaches the leftover", async () => {
  const keys = await globalKeys()
  const key = keys.press(CTRL_F)
  expect(keys.filePicker.open()).toBe(false)
  expect(key.defaultPrevented).toBe(false)
  expect(keys.leftKeys).toEqual(["f"])
})

test("Ctrl-p and Ctrl-Shift-p both open the palette, as the chain matched the name alone", async () => {
  const plain = await globalKeys()
  plain.press(CTRL_P)
  expect(plain.actionMenu.open()).toBe(true)

  const shifted = await globalKeys()
  shifted.press(CTRL_SHIFT_P)
  expect(shifted.actionMenu.open()).toBe(true)
  expect(shifted.leftKeys).toEqual([])
})

test("q and Shift-q quit, and the key is left unprevented as the chain left it", async () => {
  const keys = await globalKeys()
  expect(keys.press("q").defaultPrevented).toBe(false)
  keys.press("Q")
  expect(keys.calls.filter((call) => call === "quit")).toHaveLength(2)
  expect(keys.leftKeys).toEqual([])
})

test("a key named Q that reports no shift reaches the leftover rather than quitting", async () => {
  const keys = await globalKeys()
  keys.press("q", "Q")
  expect(keys.calls).not.toContain("quit")
  expect(keys.leftKeys).toEqual(["Q"])
})

test("Shift-c and Shift-e hand the line to $EDITOR, and a bare c reaches the leftover", async () => {
  const keys = await globalKeys()
  keys.press("C")
  keys.press("E")
  keys.press("c")
  expect(keys.calls.filter((call) => call === "addComment")).toHaveLength(2)
  expect(keys.leftKeys).toEqual(["c"])
})

test("in the tree, G as kitty names it goes to the bottom without a binding of its own", async () => {
  const keys = await globalKeys({ focusedPanel: "tree" })
  keys.press("g", "G")
  keys.press("G")
  expect(keys.calls.filter((call) => call === "goToBottom")).toHaveLength(2)
  keys.press("g")
  expect(keys.leftKeys).toEqual(["g"])
})

test("while a chord is pending every global key is declined, so the chord can complete", async () => {
  const keys = await globalKeys({}, true)
  keys.press("q")
  keys.press(CTRL_P)
  expect(keys.calls).toEqual([])
  expect(keys.actionMenu.open()).toBe(false)
  expect(keys.leftKeys).toEqual(["q", "p"])
})

test("under a capture holding the key, the layer stands aside", async () => {
  const keys = await globalKeys()
  keys.riffKeymap.capture(() => true)
  keys.press("q")
  expect(keys.calls).toEqual([])
  expect(keys.leftKeys).toEqual([])
})

test("a capture that leaves the key lets the layer take it", async () => {
  const keys = await globalKeys()
  keys.riffKeymap.capture((key) => key.name !== "p" || !key.ctrl)
  keys.press(CTRL_P)
  expect(keys.actionMenu.open()).toBe(true)
})

test("Esc with no toast is declined and unprevented; with one it clears it", async () => {
  const keys = await globalKeys()
  const declined = keys.press("\x1b")
  expect(declined.defaultPrevented).toBe(false)
  expect(keys.leftKeys).toEqual(["escape"])

  const toasted = await globalKeys()
  toasted.toast.show("saved")
  toasted.press("\x1b")
  expect(toasted.toast.current()).toBeNull()
  expect(toasted.leftKeys).toEqual([])
})

test("Esc on the overview asks to close a side panel; on the diff it leaves that to the diff's own Esc", async () => {
  const overview = await globalKeys({ viewMode: "state" })
  overview.press("\x1b")
  expect(overview.calls).toEqual(["closeSidePanel"])

  const diff = await globalKeys({ viewMode: "diff" })
  diff.press("\x1b")
  expect(diff.calls).toEqual([])
  expect(diff.leftKeys).toEqual(["escape"])
})
