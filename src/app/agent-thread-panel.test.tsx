import { afterEach, expect, test } from "bun:test"
import { SPINNER_FRAMES } from "../components/thread-panel-model"
import { mountRenderable } from "../testing/frame"
import { AGENT_NOW, agentPanelInput, agentThread } from "../testing/agent-threads"
import { createAgentThreadPanelIsland, type AgentThreadPanelIsland } from "./agent-thread-panel"

let mounted: Awaited<ReturnType<typeof mountRenderable>> | null = null
let island: AgentThreadPanelIsland | null = null
afterEach(async () => {
  island?.dispose()
  await mounted?.dispose()
  mounted = island = null
})

async function panel() {
  mounted = await mountRenderable(
    (renderer) => {
      island = createAgentThreadPanelIsland(renderer)
      return island.host
    },
    { width: 70, height: 24 }
  )
  return { island: island!, frame: mounted.frame }
}

const at = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const })

const SPIN = SPINNER_FRAMES[Math.floor(AGENT_NOW / 100) % SPINNER_FRAMES.length]!

const ASKED = [
  { author: "you" as const, at: "2026-12-14T11:50:00Z", body: "hi there" },
  { author: "riff" as const, at: "2026-12-14T11:51:00Z", body: "hello" },
  { author: "you" as const, at: "2026-12-14T11:52:00Z", body: "/opencode set the status to approved" },
]

/** The drawn lines, and the index of the first that holds `text`. */
function linesOf(drawn: string) {
  const lines = drawn.split("\n")
  return { lines, row: (text: string) => lines.findIndex((line) => line.includes(text)) }
}

test("opencode's row ends the thread while it has it: queued, then working, the spinner turning; nothing on your message", async () => {
  const { island, frame } = await panel()
  for (const state of ["queued", "working"] as const) {
    island.update(agentPanelInput([agentThread("pr", { anchor: null, state, messages: ASKED })], { width: 70 }))
    const { lines, row } = linesOf(await frame())
    const pending = row(`${SPIN} ${state}`)
    expect(lines[pending]).toContain("opencode")
    expect(pending).toBeGreaterThan(row("/opencode set the status"))
    expect(lines.filter((line) => line.includes(`${SPIN} `))).toHaveLength(1)
  }
})

test("a thread opencode deferred ends in its answer, the spinner on that answer's header: one opencode row, no second", async () => {
  const { island, frame } = await panel()
  const deferred = [...ASKED, { author: "opencode" as const, at: "2026-12-14T11:53:00Z", body: "A subagent is removing the comment." }]
  for (const state of ["queued", "working"] as const) {
    island.update(agentPanelInput([agentThread("pr", { anchor: null, state, messages: deferred })], { width: 70 }))
    const { lines, row } = linesOf(await frame())
    expect(lines[row(`${SPIN} ${state}`)]).toMatch(new RegExp(`opencode\\s+${SPIN} ${state}\\s+7m\\s*$`))
    expect(row("A subagent is removing")).toBe(row(`${SPIN} ${state}`) + 1)
    expect(lines.filter((line) => /\bopencode\b/.test(line) && !line.includes("/opencode"))).toHaveLength(1)
    expect(lines.join("\n")).not.toContain("by opencode")
  }
  island.update(agentPanelInput([agentThread("pr", { anchor: null, state: "queued", messages: deferred })], { width: 70 }, { toggledThreads: new Set(["pr"]) }))
  expect(linesOf(await frame()).lines.find((line) => line.includes("PR  A subagent is removing"))).toMatch(new RegExp(`${SPIN} opencode queued\\s*$`))
})

test("riff's row says it is thinking, then fills in with what it has streamed", async () => {
  const { island, frame } = await panel()
  const thread = agentThread("pr", { anchor: null, messages: ASKED.slice(0, 1) })
  island.update(agentPanelInput([thread], { width: 70 }, { streaming: new Map([["pr", ""]]) }))
  let view = linesOf(await frame())
  expect(view.lines[view.row(`${SPIN} thinking`)]).toContain("riff")
  expect(view.row(`${SPIN} thinking`)).toBeGreaterThan(view.row("hi there"))
  expect(view.lines.join("\n")).not.toContain("…")

  island.update(agentPanelInput([thread], { width: 70 }, { streaming: new Map([["pr", "The greeting comes from"]]) }))
  view = linesOf(await frame())
  expect(view.row("The greeting comes from")).toBeGreaterThan(view.row(`${SPIN} answering`))
})

test("a failure stays on opencode's row, its reason wrapping under it", async () => {
  const { island, frame } = await panel()
  const reason = "opencode failed before starting a subagent: rate limited, so nothing was changed"
  island.update(agentPanelInput([agentThread("pr", { anchor: null, state: "failed", summary: reason, messages: ASKED })], { width: 50 }))
  const { lines, row } = linesOf(await frame())
  expect(lines[row("✗ failed")]).toMatch(/opencode\s+✗ failed\s*$/)
  expect(row("✗ failed")).toBeGreaterThan(row("/opencode set the status"))
  expect(row("opencode failed before")).toBe(row("✗ failed") + 1)
  expect(lines.join("\n")).toContain("so nothing was")
})

test("the row goes when the answer is stored, which then says done", async () => {
  const { island, frame } = await panel()
  island.update(agentPanelInput([agentThread("pr", { anchor: null, state: "working", messages: ASKED })], { width: 70 }))
  expect(await frame()).toContain(`${SPIN} working`)
  const answered = [...ASKED, { author: "opencode" as const, at: "2026-12-14T11:53:00Z", body: "Approved the PR." }]
  island.update(agentPanelInput([agentThread("pr", { anchor: null, state: "done", summary: "no edits", messages: answered })], { width: 70 }))
  const { lines, row } = linesOf(await frame())
  expect(lines.join("\n")).not.toContain("working")
  expect(row("✓ done · no edits")).toBeLessThan(row("Approved the PR."))
  expect(lines.filter((line) => line.includes("opencode") && !line.includes("/opencode"))).toHaveLength(1)
})

test("a highlighted answer taller than the panel shows from its top, and scrollBy walks it to its last line and back", async () => {
  const { island, frame } = await panel()
  const answer = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the answer`).join("\n\n")
  const thread = agentThread("t", {
    anchor: null,
    messages: [
      { author: "you", at: "2026-12-14T11:50:00Z", body: "explain it" },
      { author: "riff", at: "2026-12-14T11:51:00Z", body: answer },
    ],
  })
  island.update(agentPanelInput([thread], { width: 70, highlightedIndex: 1 }))
  let drawn = await frame()
  expect(drawn).toContain("line 1 of the answer")
  expect(drawn).not.toContain("line 40 of the answer")
  expect(drawn).toContain("↓")

  let steps = 0
  while (island.scrollBy(1)) {
    steps++
    expect(steps).toBeLessThan(200)
  }
  drawn = await frame()
  expect(drawn).toContain("line 40 of the answer")
  expect(drawn).not.toContain("line 1 of the answer\n")
  expect(drawn).toContain("↑")
  expect(island.scrollBy(1)).toBe(false)

  while (island.scrollBy(-1)) {
    steps--
    expect(steps).toBeGreaterThanOrEqual(0)
  }
  drawn = await frame()
  expect(drawn).toContain("line 1 of the answer")
  expect(island.scrollBy(-1)).toBe(false)
})

test("moving the highlight to an answer below the fold scrolls it into view", async () => {
  const { island, frame } = await panel()
  const long = (n: number) => Array.from({ length: n }, (_, i) => `para ${i + 1}`).join("\n\n")
  const thread = agentThread("t", {
    anchor: null,
    messages: [
      { author: "you", at: "2026-12-14T11:50:00Z", body: long(6) },
      { author: "riff", at: "2026-12-14T11:51:00Z", body: "short reply at the end" },
    ],
  })
  island.update(agentPanelInput([thread], { width: 70, highlightedIndex: 0 }))
  await frame()
  const longer = agentThread("t", { ...thread, messages: [{ ...thread.messages[0]!, body: long(30) }, thread.messages[1]!] })
  island.update(agentPanelInput([longer], { width: 70, highlightedIndex: 0 }))
  expect(await frame()).not.toContain("short reply at the end")
  island.update(agentPanelInput([longer], { width: 70, highlightedIndex: 1 }))
  expect(await frame()).toContain("short reply at the end")
})

test("null hides the panel, and with no threads it says so", async () => {
  const { island, frame } = await panel()
  island.update(agentPanelInput([], { width: 70 }))
  expect(await frame()).toContain("No agent threads yet.")
  island.update(null)
  expect(island.host.visible).toBe(false)
})

test("a folded thread is one row: its anchor, the latest message, and where its agent is while one is at work", async () => {
  const { island, frame } = await panel()
  const fold = (ids: string[]) => ({ toggledThreads: new Set(ids) })
  const threads = [
    agentThread("pr", { anchor: null, state: "working", messages: ASKED }),
    agentThread("line", {
      anchor: at(3),
      messages: [
        { author: "you", at: "2026-12-14T11:40:00Z", body: "why here?" },
        { author: "riff", at: "2026-12-14T11:41:00Z", body: "Because of the greeting" },
      ],
    }),
    agentThread("idle", { anchor: at(7), messages: [{ author: "you", at: "2026-12-14T11:42:00Z", body: "not asked yet" }] }),
  ]
  island.update(agentPanelInput(threads, { width: 70 }, fold(["pr", "line", "idle"])))
  const { lines, row } = linesOf(await frame())
  expect(lines[row("PR  /opencode set the status")]).toMatch(new RegExp(`approved\\s+${SPIN} opencode working\\s*$`))
  // At rest a thread says nothing more: no count of its messages, no `✓ done`.
  expect(lines[row(":3  Because of the greeting")]).toMatch(/:3 {2}Because of the greeting\s*$/)
  expect(lines[row(":7  not asked yet")]).toMatch(/:7 {2}not asked yet\s*$/)
  expect(lines.join("\n")).not.toMatch(/\d msgs?\b|✓ done/)
  // Folded, no message's text but the latest shows.
  expect(row("hi there")).toBe(-1)
  expect(row("why here?")).toBe(-1)

  island.update(agentPanelInput(threads, { width: 70 }, fold(["line"])))
  const open = linesOf(await frame())
  expect(open.row("hi there")).toBeGreaterThan(-1)
  expect(open.row(`${SPIN} working`)).toBeGreaterThan(open.row("/opencode set the status"))
})

test("a failed run and riff at work say so folded", async () => {
  const { island, frame } = await panel()
  const failed = agentThread("pr", { anchor: null, state: "failed", summary: "no session", messages: ASKED })
  island.update(agentPanelInput([failed], { width: 70 }, { toggledThreads: new Set(["pr"]) }))
  expect(linesOf(await frame()).lines.find((line) => line.includes("PR  /opencode set"))).toMatch(/approved\s+✗ failed\s*$/)
  const asking = agentThread("pr", { anchor: null, messages: ASKED.slice(0, 1) })
  island.update(agentPanelInput([asking], { width: 70 }, { toggledThreads: new Set(["pr"]), streaming: new Map([["pr", ""]]) }))
  expect(linesOf(await frame()).lines.find((line) => line.includes("PR  hi there"))).toMatch(new RegExp(`hi there\\s+${SPIN} riff thinking\\s*$`))
})

test("the resolved shelf lists its threads folded, quiet, each saying it is resolved", async () => {
  const { island, frame } = await panel()
  const resolved = agentThread("pr", { anchor: null, resolved: true, messages: ASKED })
  island.update(agentPanelInput([resolved], { width: 70 }, { openShelves: new Set([""]) }))
  const { lines, row } = linesOf(await frame())
  expect(lines[row("1 resolved")]).toBeDefined()
  expect(lines[row("PR  /opencode")]).toMatch(/approved\s+✓ resolved\s*$/)
  expect(row("hi there")).toBe(-1)
})

test("a file's header names the file and nothing more: the panel's header keeps the count", async () => {
  const { island, frame } = await panel()
  const threads = [agentThread("a", { anchor: at(3) }), agentThread("b", { anchor: at(7), resolved: true })]
  island.update(agentPanelInput(threads, { width: 70 }, { openShelves: new Set(["src/greet.ts"]) }))
  const { lines, row } = linesOf(await frame())
  expect(lines[row("src/greet.ts")]).toMatch(/src\/greet\.ts\s*$/)
  expect(lines[row("agent threads")]).toMatch(/1 open · 1 resolved\s*$/)
  expect(lines.join("\n")).not.toMatch(/\d ✓/)
})

test("an open thread names an author only where the author changes, and says its age once, on its last message's run", async () => {
  const { island, frame } = await panel()
  const messages = [
    { author: "you" as const, at: "2026-12-14T11:40:00Z", body: "first ask" },
    { author: "you" as const, at: "2026-12-14T11:41:00Z", body: "and a second" },
    { author: "opencode" as const, at: "2026-12-14T11:50:00Z", body: "on it" },
    { author: "opencode" as const, at: "2026-12-14T11:55:00Z", body: "done now" },
  ]
  island.update(agentPanelInput([agentThread("t", { anchor: at(3), messages })], { width: 70 }))
  const { lines, row } = linesOf(await frame())
  const authors = lines.filter((line) => /\b(you|opencode)\b/.test(line))
  expect(authors).toHaveLength(2)
  expect(lines[row(":3  you")]).toMatch(/you\s*$/)
  // The run's later message starts in the column of the text above it, on the row its author's would be.
  expect(row("and a second")).toBe(row("first ask") + 2)
  expect(lines[row("and a second")]!.indexOf("and a second")).toBe(lines[row("first ask")]!.indexOf("first ask"))
  expect(lines[row("opencode")]).toMatch(/opencode\s+5m\s*$/)
  expect(lines.filter((line) => /\b\d+m\s*$/.test(line))).toHaveLength(1)
})

test("a message that carries an agent's state keeps its author row though its author spoke just before", async () => {
  const { island, frame } = await panel()
  const messages = [
    { author: "you" as const, at: "2026-12-14T11:40:00Z", body: "fix it" },
    { author: "opencode" as const, at: "2026-12-14T11:50:00Z", body: "looking" },
    { author: "opencode" as const, at: "2026-12-14T11:55:00Z", body: "fixed" },
  ]
  island.update(agentPanelInput([agentThread("t", { anchor: at(3), state: "done", summary: "edited 1 file", messages })], { width: 70 }))
  const { lines, row } = linesOf(await frame())
  expect(lines.filter((line) => /\bopencode\b/.test(line))).toHaveLength(2)
  expect(row("✓ done · edited 1 file")).toBe(row("fixed") - 1)
  expect(lines[row("✓ done")]).toMatch(/5m\s*$/)
})

test("the hints are four keys while the panel has focus, and none without it", async () => {
  const { island, frame } = await panel()
  const threads = [agentThread("t", { anchor: at(3) })]
  island.update(agentPanelInput(threads, { width: 70, focused: true }))
  let lines = linesOf(await frame()).lines
  expect(lines.findLast((line) => line.trim() !== "")!.trim()).toBe("n new  r reply  x resolve  za fold  g? more")
  island.update(agentPanelInput(threads, { width: 70, focused: false }))
  lines = linesOf(await frame()).lines
  expect(lines.join("\n")).not.toMatch(/Ctrl-l|n new|g\? more/)
})
