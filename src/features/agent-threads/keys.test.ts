import { describe, expect, test } from "bun:test"
import { createInitialState, type AppState } from "../../state"
import { keymapHarness } from "../../testing/keymap-keys"
import { panelState, threadPanelKeys } from "../../testing/thread-panel-keys"
import { agentThread } from "../../testing/agent-threads"
import { registerAgentThreadsKeys } from "./keys"
import { createAgentThreadsState } from "./state"
import { agentThreadStops } from "./adapter"

const CTRL = { d: "\x04", e: "\x05", n: "\x0e", u: "\x15" }
const ENTER = "\r"

const at = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const })
/** A thread on line 2 with riff's answer, one on line 5, and a resolved one on line 7 behind the file's shelf. */
const THREADS = [
  agentThread("t1", {
    anchor: at(2),
    messages: [
      { author: "you", at: "2026-12-14T11:00:00Z", body: "why two?" },
      { author: "riff", at: "2026-12-14T11:00:30Z", body: "see https://example.com/two" },
    ],
  }),
  agentThread("t2", { anchor: at(5), messages: [{ author: "you", at: "2026-12-14T11:01:00Z", body: "why five?" }] }),
  agentThread("t3", { anchor: at(7), resolved: true, messages: [{ author: "you", at: "2026-12-14T11:02:00Z", body: "settled" }] }),
]

/**
 * The agent panel's layer on a real keymap, open and focused on THREADS,
 * every hand-off to the app recorded in `calls` in the words the human
 * panel's harness uses, so one table can hold both to the same keys.
 */
async function agentPanelKeys(threads = THREADS) {
  const harness = await keymapHarness()
  let state: AppState = { ...createInitialState([], [], "test", ""), appMode: "pr", focusedPanel: "agent-threads" }
  const agentThreads = createAgentThreadsState()
  agentThreads.set(threads)
  agentThreads.show()
  const calls: string[] = []
  registerAgentThreadsKeys(harness.riffKeymap, {
    getState: () => state,
    setState: (update) => {
      state = update(state)
    },
    render() {},
    agentThreads,
    goTo: (stop) => void calls.push(`sync ${stop.line}`),
    geometry: () => ({ textWidth: 40, viewportRows: 6 }),
    copyText: (text) => void calls.push(`copy ${text}`),
    openInEditor: (filename, line) => void calls.push(`editor ${filename}:${line}`),
    toggleHelp: () => void calls.push("help"),
    openLinks: (messages, action) => void calls.push(`links ${action} ${messages.map((m) => m.title).join(",")}`),
  })
  return { ...harness, calls, agentThreads, state: () => state, stops: () => agentThreadStops(agentThreads.threads(), agentThreads.view()) }
}

/**
 * The keys both panels share, pressed on each with the highlight on a
 * thread's first message, and what each must do. The two harnesses record
 * in their own words; `human` and `agent` read the same outcome off each.
 */
const SHARED: Array<{ keys: string[]; does: string; human: (k: Awaited<ReturnType<typeof threadPanelKeys>>) => unknown; agent: (k: Awaited<ReturnType<typeof agentPanelKeys>>) => unknown; expected: unknown }> = [
  { keys: ["g", "?"], does: "g? shows the keymap", human: (k) => k.calls, agent: (k) => k.calls, expected: ["help"] },
  { keys: ["o"], does: "o opens the thread's file in $EDITOR", human: (k) => k.calls.map((c) => c.split(" ")[0]), agent: (k) => k.calls.map((c) => c.split(" ")[0]), expected: ["editor"] },
  // The human harness names its Y `copyBody`.
  { keys: ["Y"], does: "Y copies the message's text", human: (k) => k.calls.map((c) => c.split(" ")[0]), agent: (k) => k.calls.map((c) => (c.startsWith("copy ") ? "copyBody" : c)), expected: ["copyBody"] },
  { keys: ["g", "x"], does: "gx opens a link in the thread", human: (k) => k.calls.map((c) => c.split(" ").at(-1)), agent: (k) => k.calls.map((c) => c.split(" ")[1]), expected: ["open"] },
  { keys: ["g", "X"], does: "gX copies a link in the thread", human: (k) => k.calls.map((c) => c.split(" ").at(-1)), agent: (k) => k.calls.map((c) => c.split(" ")[1]), expected: ["copy"] },
  { keys: [CTRL.e], does: "Ctrl-e widens the thread column", human: (k) => k.state().inlineCommentOverlay.expanded, agent: (k) => k.state().inlineCommentOverlay.expanded, expected: true },
  { keys: [CTRL.e, CTRL.e], does: "Ctrl-e twice narrows it again", human: (k) => k.state().inlineCommentOverlay.expanded, agent: (k) => k.state().inlineCommentOverlay.expanded, expected: false },
  { keys: ["H"], does: "H shows open threads only", human: (k) => k.calls, agent: (k) => (k.agentThreads.openOnly() ? ["openOnly"] : []), expected: ["openOnly"] },
  { keys: ["G", "g", "g"], does: "G then gg lands on the first row", human: (k) => k.overlay().highlightedIndex, agent: (k) => k.agentThreads.highlightedIndex(), expected: 0 },
  { keys: ["z", "a", "z", "a"], does: "za twice leaves the thread as it was", human: (k) => k.overlay().expandedThreadIds.size, agent: (k) => k.agentThreads.toggledThreads().size, expected: 0 },
]

describe("the keys both thread panels share", () => {
  for (const row of SHARED) {
    test(`${row.does}, on the human panel and the agent panel alike`, async () => {
      const human = await threadPanelKeys(panelState())
      const agent = await agentPanelKeys()
      for (const key of row.keys) {
        human.press(key)
        agent.press(key)
      }
      expect(row.human(human)).toEqual(row.expected)
      expect(row.agent(agent)).toEqual(row.expected)
      expect(human.leftKeys).toEqual([])
      expect(agent.leftKeys).toEqual([])
    })
  }
})

describe("the agent panel's keys", () => {
  test("za folds the highlighted thread to one row and unfolds it, the highlight kept on it", async () => {
    const keys = await agentPanelKeys()
    expect(keys.stops()).toBe(4)
    keys.press("j")
    keys.press("z")
    keys.press("a")
    expect(keys.agentThreads.toggledThreads().has("t1")).toBe(true)
    expect(keys.stops()).toBe(3)
    expect(keys.agentThreads.highlightedIndex()).toBe(0)
    keys.press("z")
    keys.press("a")
    expect(keys.agentThreads.toggledThreads().has("t1")).toBe(false)
    expect(keys.stops()).toBe(4)
  })

  test("a z that another key broke off folds nothing", async () => {
    const keys = await agentPanelKeys()
    keys.press("z")
    keys.press("j")
    keys.press("a")
    expect(keys.agentThreads.toggledThreads().size).toBe(0)
  })

  test("za and Enter on the shelf open it, its resolved thread folded to a row; Enter again closes it", async () => {
    const keys = await agentPanelKeys()
    keys.press("G")
    expect(keys.agentThreads.highlightedIndex()).toBe(3)
    keys.press("z")
    keys.press("a")
    expect(keys.agentThreads.openShelves().has("src/greet.ts")).toBe(true)
    expect(keys.stops()).toBe(5)
    keys.press(ENTER)
    expect(keys.agentThreads.openShelves().has("src/greet.ts")).toBe(false)
    keys.press(ENTER)
    expect(keys.agentThreads.openShelves().has("src/greet.ts")).toBe(true)
  })

  test("Enter brings the diff's cursor to the thread's line and hands the diff focus; on the PR's thread it does nothing", async () => {
    const keys = await agentPanelKeys([agentThread("pr", { anchor: null }), ...THREADS])
    keys.press(ENTER)
    expect(keys.calls).toEqual([])
    expect(keys.state().focusedPanel).toBe("agent-threads")
    keys.press("J")
    expect(keys.calls).toEqual(["sync 2"])
    keys.press(ENTER)
    expect(keys.calls).toEqual(["sync 2", "sync 2"])
    expect(keys.state().focusedPanel).toBe("diff")
  })

  test("J, Shift-down and Ctrl-n go to the next thread or shelf, K back to the one before, held at the ends", async () => {
    const keys = await agentPanelKeys()
    keys.press("J")
    expect(keys.agentThreads.highlightedIndex()).toBe(2)
    keys.press(CTRL.n)
    expect(keys.agentThreads.highlightedIndex()).toBe(3)
    keys.press("J")
    expect(keys.agentThreads.highlightedIndex()).toBe(3)
    keys.press("K")
    expect(keys.agentThreads.highlightedIndex()).toBe(2)
    keys.press("K")
    keys.press("K")
    expect(keys.agentThreads.highlightedIndex()).toBe(0)
    keys.press("\x1b[1;2B")
    expect(keys.agentThreads.highlightedIndex()).toBe(2)
    expect(keys.calls).toEqual(["sync 5", "sync 5", "sync 2", "sync 2", "sync 5"])
  })

  test("Ctrl-d goes half a page of drawn rows down and Ctrl-u back up, the diff's cursor along", async () => {
    const keys = await agentPanelKeys()
    keys.press(CTRL.d)
    const down = keys.agentThreads.highlightedIndex()
    expect(down).toBeGreaterThan(0)
    keys.press(CTRL.u)
    expect(keys.agentThreads.highlightedIndex()).toBeLessThan(down)
    expect(keys.calls.length).toBeGreaterThanOrEqual(1)
  })

  test("H leaves resolved threads out, shelf and all, and brings them back", async () => {
    const keys = await agentPanelKeys()
    keys.press("J")
    keys.press("H")
    expect(keys.stops()).toBe(3)
    expect(keys.agentThreads.highlightedIndex()).toBe(2)
    keys.press("H")
    expect(keys.stops()).toBe(4)
  })

  test("gx is the links, not a resolve: the thread's messages, the highlighted one first", async () => {
    const keys = await agentPanelKeys()
    keys.press("j")
    keys.press("g")
    keys.press("x")
    expect(keys.calls).toEqual(["sync 2", "links open @riff,@you"])
    expect(keys.agentThreads.threads()[0]!.resolved).toBe(false)
  })

  test("o and Y do nothing on the PR's thread and a shelf: neither is on a file, nor a message", async () => {
    const keys = await agentPanelKeys([agentThread("pr", { anchor: null }), THREADS[2]!])
    keys.press("o")
    keys.press("j")
    keys.press("o")
    keys.press("Y")
    expect(keys.calls).toEqual([])
    expect(keys.leftKeys).toEqual([])
  })
})
