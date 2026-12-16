import { test, expect, describe, afterEach } from "bun:test"
import { TextAttributes, type CliRenderer } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"
import { createThreadPanelIsland } from "../app/thread-panel"
import { authorColour } from "./author-colour"
import type { ThreadPanelInput } from "./thread-panel-model"
import { attributesAt, bgAt, fgAt, ints, mountRenderable } from "../testing/frame"
import { colors, theme } from "../theme"
import type { Comment } from "../types"
import { agentPanelInput, agentThread } from "../testing/agent-threads"

const WIDTH = 64
const HEIGHT = 34
// The full focused hint set runs past any panel the diff leaves room for; a wide one shows all of it.
const WIDE = 160

type Spans = ReturnType<TestRendererSetup["captureSpans"]>

let mounted: Awaited<ReturnType<typeof mountRenderable>> | null = null

afterEach(async () => {
  await mounted?.dispose()
  mounted = null
})

// Within 30 days, so the time is a bucket rather than a locale-dependent date.
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function comment(id: string, line: number, fields: Partial<Comment> = {}): Comment {
  return {
    id,
    filename: "src/greet.ts",
    line,
    side: "RIGHT",
    body: `body of ${id}`,
    createdAt: minutesAgo(5),
    status: "synced",
    author: "alice",
    ...fields,
  }
}

let island: ReturnType<typeof createThreadPanelIsland> | null = null

function panelInput(props: Partial<ThreadPanelInput>, width: number): ThreadPanelInput & { now: number } {
  return {
    comments: [],
    scopeFilename: "src/greet.ts",
    composeFilename: "src/greet.ts",
    line: 3,
    replyTarget: null,
    viewer: null,
    note: false,
    mode: "view",
    appMode: "local",
    highlightedIndex: 0,
    editingId: null,
    draft: "",
    focused: false,
    expanded: false,
    width,
    viewportRows: 0,
    pickerRoom: null,
    mentionPicker: null,
    emojiPicker: null,
    symbolPicker: null,
    symbolCandidates: [],
    mentionCandidates: [],
    mentionSearchQuery: null,
    expandedThreadIds: new Set(),
    openShelves: new Set(),
    unseenIds: new Set(),
    filter: "",
    filterInput: false,
    openOnly: null,
    flashLabels: new Map(),
    now: Date.now(),
    ...props,
  }
}

async function mountPanel(props: Partial<ThreadPanelInput> = {}, width = WIDTH, height = HEIGHT) {
  await mounted?.dispose()
  mounted = await mountRenderable(
    (renderer) => {
      island = createThreadPanelIsland(renderer as unknown as CliRenderer)
      island.update(panelInput(props, width))
      return island.host
    },
    { width, height }
  )
  const rows = (await mounted.frame()).split("\n")
  return { rows, spans: mounted.setup.captureSpans() }
}

const rowWith = (rows: string[], text: string) => rows.findIndex((row) => row.includes(text))

function fgOf(rows: string[], spans: Spans, text: string, from = 0) {
  const y = rows.findIndex((row, i) => i >= from && row.includes(text))
  expect(y).toBeGreaterThanOrEqual(0)
  return fgAt(spans, rows[y]!.indexOf(text), y)
}

const hintRow = (rows: string[]) => rows[rows.length - 1]!.trim()
/** The stack's rows, from under the panel's header to its last row of text, past the panel's inset and with runs of spaces drawn as one. */
function stack(rows: string[]): string[] {
  const body = rows.slice(2, rows.length - 1)
  return body.slice(0, body.findLastIndex((row) => row.trim() !== "") + 1).map((row) => row.slice(3).replace(/\s{2,}/g, " "))
}
/** The shelf's row, which the header's count of resolved threads is not. */
const shelfRow = (rows: string[]) => rows.findIndex((row, y) => y > 0 && /✓ \d+ resolved/.test(row))

describe("the thread panel's open thread", () => {
  const thread = [
    comment("r1", 3, { status: "local", localEdit: "body of r1, edited", createdAt: minutesAgo(3 * 24 * 60) }),
    comment("r2", 3, { inReplyTo: "r1", status: "pending", author: "bob", createdAt: minutesAgo(120) }),
    comment("r3", 3, { inReplyTo: "r1", status: "synced", author: "@you" }),
  ]

  test("starts on its first comment's row: the line in the gutter, who, what is out of the ordinary, and the age at the right edge", async () => {
    const { rows } = await mountPanel({ comments: thread, editingId: "r1" })
    const first = rowWith(rows, ":3  alice")
    expect(rows[first]!.slice(3)).toMatch(/^▸ :3 {2}alice {2}◌ local {2}edited {2}editing\s+3d$/)
    expect(rows[first]!.length).toBe(WIDTH - 3)
    // What is said starts under who said it, past the caret's cells and the gutter.
    expect(rows[first + 1]!.slice(3)).toBe("      body of r1, edited")

    // A reply follows under one blank row, with no further indent.
    expect(rows[first + 2]!.trim()).toBe("")
    expect(rows[first + 3]!.slice(3)).toMatch(/^ {6}bob {2}◌ pending\s+2h$/)
    expect(rows[first + 4]!.slice(3)).toBe("      body of r2")
    expect(rows[first + 5]!.trim()).toBe("")
    // A synced comment has nothing to say of itself.
    expect(rows[first + 6]!.slice(3)).toMatch(/^ {6}you\s+5m$/)
    expect(rows.join("\n")).not.toMatch(/[@\[└●]/)
  })

  test("comes under its file's header when the panel shows all files", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, scopeFilename: null })
    const file = rowWith(rows, "src/greet.ts")
    expect(rows[file]!.slice(3)).toMatch(/^src\/greet\.ts\s+1 open$/)
    expect(rows[file]!.length).toBe(WIDTH - 3)
    expect(fgAt(spans, rows[file]!.indexOf("src/"), file)).toEqual(ints(theme.overlay0))
    expect(fgAt(spans, rows[file]!.indexOf("greet.ts"), file)).toEqual(ints(theme.text))
    expect(fgAt(spans, rows[file]!.indexOf("1 open"), file)).toEqual(ints(theme.subtext0))
    expect(rows[file + 1]!.trim()).toBe("")
    expect(rows[file + 2]!.slice(3)).toMatch(/^▸ :3 {2}alice/)
    expect(rows[0]).toContain("all files")
  })

  test("keeps one rhythm: a blank row over every comment and under a file's header, two over the next file's", async () => {
    const comments = [
      comment("a1", 1),
      comment("a2", 1, { inReplyTo: "a1", author: "bob" }),
      comment("b1", 2),
      comment("c1", 4, { filename: "src/util/format.ts" }),
    ]
    const all = await mountPanel({ comments, scopeFilename: null })
    expect(stack(all.rows)).toEqual([
      "src/greet.ts 2 open",
      "",
      "▸ :1 alice 5m",
      " body of a1",
      "",
      " bob 5m",
      " body of a2",
      "",
      " :2 alice 5m",
      " body of b1",
      "",
      "",
      "src/util/format.ts 1 open",
      "",
      " :4 alice 5m",
      " body of c1",
    ])
    const scoped = await mountPanel({ comments: comments.slice(0, 3) })
    expect(stack(scoped.rows)).toEqual(["▸ :1 alice 5m", " body of a1", "", " bob 5m", " body of a2", "", " :2 alice 5m", " body of b1"])
  })

  test("starts every comment of a file in one column, as wide as the file's widest line asks", async () => {
    const comments = [comment("a1", 7), comment("a2", 7, { inReplyTo: "a1", author: "bob" }), comment("b1", 1200, { startLine: 1190 })]
    const { rows } = await mountPanel({ comments })
    const column = 3 + 2 + ":1190-1200".length + 2
    for (const text of ["alice", "body of a1", "bob", "body of a2", "body of b1"]) {
      expect(rows[rowWith(rows, text)]!.indexOf(text)).toBe(column)
    }
    expect(rows[rowWith(rows, ":7 ")]!.indexOf(":7")).toBe(3 + 2)
    expect(rows[rowWith(rows, ":1190-1200")]!.indexOf(":1190-1200")).toBe(3 + 2)
  })

  test("counts a file's resolved threads in green beside the open ones", async () => {
    const comments = [...thread, comment("s1", 9, { isThreadResolved: true })]
    const { rows, spans } = await mountPanel({ comments, scopeFilename: null })
    const file = rowWith(rows, "src/greet.ts")
    expect(rows[file]!.slice(3)).toMatch(/^src\/greet\.ts\s+1 open · 1 ✓$/)
    expect(rows[file]!.length).toBe(WIDTH - 3)
    expect(fgAt(spans, rows[file]!.indexOf("1 open"), file)).toEqual(ints(theme.subtext0))
    expect(fgAt(spans, rows[file]!.indexOf("·"), file)).toEqual(ints(theme.overlay0))
    expect(fgAt(spans, rows[file]!.indexOf("1 ✓"), file)).toEqual(ints(theme.green))
    expect(fgAt(spans, rows[file]!.indexOf("✓"), file)).toEqual(ints(theme.green))
  })

  test("has a few colours, each for one thing: who, where, and what is out of the ordinary", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, scopeFilename: null, editingId: "r1" })
    const boldAt = (text: string) => {
      const y = rowWith(rows, text)
      return (attributesAt(spans, rows[y]!.indexOf(text), y)! & TextAttributes.BOLD) === TextAttributes.BOLD
    }
    // A thread's line, as the diff's cursor line number, but for the weight.
    expect(fgOf(rows, spans, ":3 ")).toEqual(ints(theme.lavender))
    expect(boldAt(":3 ")).toBe(false)
    // Each author their own, and the viewer green.
    expect(fgOf(rows, spans, "alice")).toEqual(ints(authorColour("alice", null)))
    expect(fgOf(rows, spans, "bob")).toEqual(ints(authorColour("bob", null)))
    expect(fgOf(rows, spans, "you")).toEqual(ints(theme.green))
    expect(new Set(["alice", "bob", "you"].map((name) => String(fgOf(rows, spans, name)))).size).toBe(3)
    for (const name of ["alice", "bob", "you"]) expect(boldAt(name)).toBe(true)
    // Not yet on GitHub is yellow; that it was edited is only said.
    expect(fgOf(rows, spans, "◌ local")).toEqual(ints(theme.yellow))
    expect(fgOf(rows, spans, "◌ pending")).toEqual(ints(theme.yellow))
    expect(fgOf(rows, spans, "edited")).toEqual(ints(theme.overlay1))
    expect(fgOf(rows, spans, "editing")).toEqual(ints(theme.overlay1))
    expect(fgOf(rows, spans, " 3d")).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "body of r1")).toEqual(ints(theme.text))
    expect(fgOf(rows, spans, "▸")).toEqual(ints(theme.blue))

    // Every cell of text between the panel's header and its hints is one of these and nothing else.
    const palette = [
      theme.text,
      theme.subtext0,
      theme.overlay1,
      theme.overlay0,
      theme.lavender,
      theme.yellow,
      theme.blue,
      theme.green,
      authorColour("alice", null),
      authorColour("bob", null),
    ].map((shade) => String(ints(shade)))
    for (let y = 1; y < rows.length - 1; y++) {
      for (const span of spans.lines[y]!.spans) {
        if (span.text.trim() !== "") expect(palette).toContain(String(span.fg.toInts()))
      }
    }
  })

  test("sets the highlighted comment on surface0, the others and the blank rows around it on mantle", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, highlightedIndex: 1 })
    const reply = rowWith(rows, "bob")
    for (const blank of [reply - 1, reply + 2]) {
      expect(rows[blank]!.trim()).toBe("")
      expect(bgAt(spans, 10, blank)).toEqual(ints(theme.mantle))
    }
    expect(rows[reply]!.slice(3, 5)).toBe("▸ ")
    expect(bgAt(spans, rows[reply]!.indexOf("bob"), reply)).toEqual(ints(theme.surface0))
    expect(bgAt(spans, rows[reply + 1]!.indexOf("body"), reply + 1)).toEqual(ints(theme.surface0))
    const root = rowWith(rows, "alice")
    expect(rows[root]!.slice(3, 5)).toBe("  ")
    expect(bgAt(spans, rows[root]!.indexOf("alice"), root)).toEqual(ints(theme.mantle))
  })

  test("says a thread is outdated in words on its first comment, and marks an unseen comment beside its age", async () => {
    const outdated = [comment("o1", 7, { outdated: true }), comment("o2", 7, { inReplyTo: "o1", author: "bob" })]
    const { rows, spans } = await mountPanel({ comments: outdated, unseenIds: new Set(["o2"]) })
    expect(rows[rowWith(rows, ":7")]!.slice(3)).toMatch(/^▸ :7 {2}alice {2}⊘ outdated\s+5m$/)
    expect(fgOf(rows, spans, "⊘ outdated")).toEqual(ints(theme.peach))
    expect(rows[rowWith(rows, "bob")]!.slice(3)).toMatch(/^ {6}bob\s+● 5m$/)
    // The dot the tree and the feed mark the unseen with.
    expect(fgOf(rows, spans, "●")).toEqual(ints(theme.blue))
  })

  test("names a body's images and shows its reactions, in the column of what is said", async () => {
    const pictured = [
      comment("p1", 3, {
        body: "see\n\n![before](https://example.com/a.png)\n\n![after](https://example.com/b.png)",
        reactions: [{ content: "+1", count: 2, viewerHasReacted: false }],
      }),
      comment("p2", 3, { inReplyTo: "p1", body: "![shot](https://example.com/c.png)" }),
    ]
    const { rows, spans } = await mountPanel({ comments: pictured })
    const first = rowWith(rows, "▣ 1. before")
    expect(rows[first]!.indexOf("▣")).toBe(3 + 6)
    expect(rows[first + 1]!.trim()).toBe("▣ 2. after")
    expect(fgOf(rows, spans, "▣")).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "before")).toEqual(ints(theme.sapphire))

    // Straight under what the comment says and shows; the reply follows the blank row after.
    const reactions = rowWith(rows, "👍 2")
    expect(reactions).toBe(first + 2)
    expect(fgOf(rows, spans, "👍 2")).toEqual(ints(theme.subtext1))
    expect(rows[reactions + 1]!.trim()).toBe("")
    expect(rows[reactions + 2]!.slice(3)).toMatch(/^ {6}alice\s+5m$/)

    const single = rowWith(rows, "▣ shot")
    expect(rows[single]!.indexOf("▣")).toBe(3 + 6)
  })
})

describe("the thread panel's one gutter", () => {
  // Past the panel's inset, the caret's cells, the widest line and the gap after it.
  const column = 3 + 2 + ":1035".length + 2

  test("starts every author and body at one column across files, as wide as the widest line in the panel asks", async () => {
    const comments = [
      comment("a1", 40),
      comment("a2", 40, { inReplyTo: "a1", author: "bob" }),
      comment("b1", 1035, { filename: "src/util/format.ts", author: "carol" }),
      comment("c1", 7, { filename: "src/util/format.ts", author: "dave", isThreadResolved: true }),
    ]
    const { rows } = await mountPanel({ comments, scopeFilename: null, openShelves: new Set(["src/util/format.ts"]) }, WIDTH, 40)
    for (const text of ["alice", "body of a1", "bob", "body of a2", "carol", "body of b1", "dave"]) {
      expect(rows[rowWith(rows, text)]!.indexOf(text)).toBe(column)
    }
    // The line numbers stay where the caret's cells leave them, the caret outside their column.
    for (const label of [":40 ", ":1035 ", ":7 "]) expect(rows[rowWith(rows, label)]!.indexOf(label)).toBe(3 + 2)
    expect(rows[rowWith(rows, "alice")]!.slice(3, 5)).toBe("▸ ")
  })

  test("in the agent panel too: open threads, folded ones and their lost and moved chips", async () => {
    const threads = [
      agentThread("t40", { anchor: { filename: "src/greet.ts", line: 40, side: "RIGHT" } }),
      agentThread("t1035", {
        anchor: { filename: "src/util/format.ts", line: 1035, side: "RIGHT" },
        placement: { kind: "moved", fromLine: 1030 },
      }),
      agentThread("t9", { anchor: { filename: "src/util/format.ts", line: 9, side: "RIGHT" }, placement: { kind: "lost" } }),
      agentThread("tpr", { anchor: null }),
    ]
    await mounted?.dispose()
    mounted = await mountRenderable(
      (renderer) => {
        island = createThreadPanelIsland(renderer as unknown as CliRenderer)
        island.update(agentPanelInput(threads, { width: WIDTH }, { toggledThreads: new Set(["tpr"]) }))
        return island.host
      },
      { width: WIDTH, height: HEIGHT }
    )
    const rows = (await mounted.frame()).split("\n")
    for (const text of ["why t40?", "why t1035?", "why t9?", "why tpr?"]) {
      expect(rows[rowWith(rows, text)]!.indexOf(text)).toBe(column)
    }
    for (const y of [rowWith(rows, "why t40?") - 1, rowWith(rows, "why t1035?") - 1]) expect(rows[y]!.indexOf("you")).toBe(column)
    // An open thread says where its line went beside its author, so the chip follows the one column.
    const moved = rowWith(rows, "moved :1030")
    expect(rows[moved]!.indexOf("you")).toBe(column)
    expect(rows[rowWith(rows, "⊘ lost")]!.indexOf("why t9?")).toBe(column)
    for (const label of [":40 ", ":1035 ", ":9 ", "PR "]) expect(rows[rowWith(rows, label)]!.indexOf(label)).toBe(3 + 2)
  })

  test("a thread whose lines were changed says so, open beside its author and folded at its row's end", async () => {
    const threads = [
      agentThread("t13", { anchor: { filename: "src/calc.ts", line: 14, startLine: 13, side: "RIGHT" }, placement: { kind: "changed", fromLine: 13 } }),
      agentThread("t20", { anchor: { filename: "src/calc.ts", line: 20, side: "RIGHT" }, placement: { kind: "changed", fromLine: 20 } }),
    ]
    await mounted?.dispose()
    mounted = await mountRenderable(
      (renderer) => {
        island = createThreadPanelIsland(renderer as unknown as CliRenderer)
        island.update(agentPanelInput(threads, { width: WIDTH }, { toggledThreads: new Set(["t20"]) }))
        return island.host
      },
      { width: WIDTH, height: HEIGHT }
    )
    const rows = (await mounted.frame()).split("\n")
    const open = rowWith(rows, "changed :13 → :13-14")
    expect(rows[open]!.indexOf("you")).toBe(3 + 2 + ":13-14".length + 2)
    const folded = rowWith(rows, "why t20?")
    expect(rows[folded]).toMatch(/changed :20\s*$/)
    expect(rows.some((row) => row.includes("⊘ lost"))).toBe(false)
  })
})

describe("the PR's conversation in the thread panel", () => {
  test("has no gutter: an entry's author starts right past the caret's cells, a review's verdict beside it", async () => {
    const entry = (id: string, fields: Partial<Comment>) => comment(id, 0, { filename: "", ...fields })
    const comments = [
      entry("conversation-1", { conversation: { kind: "comment", githubId: 1 } }),
      entry("review-2", { author: "bob", conversation: { kind: "review", reviewId: 2, state: "APPROVED" } }),
    ]
    const { rows } = await mountPanel({ comments, scopeFilename: null })
    expect(stack(rows)).toEqual([
      "PR conversation 2",
      "",
      "▸ alice 5m",
      " body of conversation-1",
      "",
      " bob review · approved 5m",
      " body of review-2",
    ])
    expect(rows[rowWith(rows, "alice")]!.slice(3)).toMatch(/^▸ alice\s+5m$/)
    expect(rows[rowWith(rows, "body of review-2")]!.indexOf("body")).toBe(3 + 2)
  })
})

describe("the thread panel as the highlight moves", () => {
  // Three files: threads with replies, an outdated one, a body that wraps, and resolved ones behind two shelves.
  const comments = [
    comment("a1", 3),
    comment("a2", 3, { inReplyTo: "a1", author: "bob" }),
    comment("a3", 3, { inReplyTo: "a1", author: "carol", status: "local" }),
    comment("b1", 48, { startLine: 41, outdated: true, body: "A remark long enough to wrap across more than one of the panel's rows, by word." }),
    comment("s1", 60, { isThreadResolved: true }),
    comment("s2", 70, { isThreadResolved: true }),
    comment("m1", 9, { filename: "src/middle.ts", author: "dave" }),
    comment("m2", 9, { filename: "src/middle.ts", inReplyTo: "m1" }),
    comment("m3", 1200, { filename: "src/middle.ts", isThreadResolved: true }),
    comment("z1", 5, { filename: "src/util/zeta.ts" }),
    comment("z2", 8, { filename: "src/util/zeta.ts", author: "erin" }),
  ]
  const TALL = 60
  // The stops of the display order: six comments of the first two files' open threads, two shelves, two more threads.
  const STOPS = 10
  const walk = [...Array(STOPS).keys(), ...[...Array(STOPS).keys()].reverse()]

  /** The panel as drawn, without the caret that marks the highlight and the hint row that follows it. */
  async function drawnWith(props: Partial<ThreadPanelInput>) {
    island!.update(panelInput({ comments, scopeFilename: null, focused: true, viewportRows: TALL - 4, ...props }, WIDTH))
    const rows = (await mounted!.frame()).split("\n")
    const layout = island!.layout()!
    return {
      rows: rows.slice(0, -1).map((row) => row.replace(/^( +)▸ /, "$1  ")),
      tops: [...layout.tops].sort(([a], [b]) => a.localeCompare(b)),
      bottom: layout.bottom,
      highlighted: rows.findIndex((row) => /^ +▸ /.test(row) && !/✓ \d+ resolved/.test(row)),
    }
  }

  test("j and k through a panel of several files move the highlight and nothing else: every row keeps its place and the stack its height", async () => {
    await mountPanel({ comments, scopeFilename: null, focused: true, viewportRows: TALL - 4 }, WIDTH, TALL)
    const first = await drawnWith({ highlightedIndex: 0 })
    expect(first.tops).toHaveLength(STOPS)
    const carets = new Set<number>()
    for (const highlightedIndex of walk) {
      const step = await drawnWith({ highlightedIndex })
      expect(step.tops).toEqual(first.tops)
      expect(step.bottom).toBe(first.bottom)
      expect(step.rows).toEqual(first.rows)
      if (step.highlighted >= 0) carets.add(step.highlighted)
    }
    // The caret did move: onto each of the eight comments.
    expect(carets.size).toBe(8)
  })

  test("neither does replying, editing or starting a new comment: only the shades change", async () => {
    await mountPanel({ comments, scopeFilename: null, focused: true, viewportRows: TALL - 4 }, WIDTH, TALL)
    const reading = await drawnWith({ highlightedIndex: 1 })
    const writing: Partial<ThreadPanelInput>[] = [
      { mode: "compose", replyTarget: { root: comments[0]!, last: comments[2]! }, highlightedIndex: 1 },
      { mode: "edit", editingId: "a3", highlightedIndex: 2 },
      { mode: "compose", highlightedIndex: 1 },
      { mode: "view", highlightedIndex: 1, focused: false },
    ]
    for (const props of writing) {
      const step = await drawnWith(props)
      expect(step.tops).toEqual(reading.tops)
      expect(step.bottom).toBe(reading.bottom)
    }
  })

  test("nor does the highlight on a page of a panel too short for every thread", async () => {
    const SHORT = 20
    await mountPanel({ comments, scopeFilename: null, focused: true, viewportRows: SHORT - 4 }, WIDTH, SHORT)
    const at = async (highlightedIndex: number) => {
      island!.update(panelInput({ comments, scopeFilename: null, focused: true, viewportRows: SHORT - 4, highlightedIndex }, WIDTH))
      await mounted!.frame()
      return [...island!.layout()!.tops].sort(([a], [b]) => a.localeCompare(b))
    }
    // The first file's four open comments are one page.
    const page = await at(0)
    for (const highlightedIndex of [1, 2, 3, 2, 1, 0]) expect(await at(highlightedIndex)).toEqual(page)
  })
})

describe("the thread panel's folded thread", () => {
  const resolved = (count: number, fields: Partial<Comment> = {}) =>
    Array.from({ length: count }, (_, i) =>
      comment(`c${i}`, 5, { inReplyTo: i === 0 ? undefined : "c0", isThreadResolved: i === 0 ? true : undefined, ...fields })
    )
  // A resolved thread is drawn only while its file's shelf is open.
  const openShelves = new Set(["src/greet.ts"])

  test("is one row: caret, line, who, how it starts, and at the right edge how many replies it hides", async () => {
    const { rows } = await mountPanel({ comments: [comment("x1", 1), ...resolved(3)], openShelves })
    const row = rowWith(rows, ":5  alice")
    expect(rows[row]!.slice(3)).toMatch(/^ {2}:5 {2}alice {2}body of c0\s+\+2$/)
    expect(rows[row]!.length).toBe(WIDTH - 3)
    expect(rows.filter((each) => each.includes("body of c0"))).toHaveLength(1)
    expect(rows.join("\n")).not.toContain("body of c1")
  })

  test("says no count for a lone comment", async () => {
    const { rows } = await mountPanel({ comments: resolved(1), openShelves, highlightedIndex: 1 })
    expect(rows[rowWith(rows, ":5  alice")]!.slice(3)).toBe("▸ :5  alice  body of c0")
  })

  test("is overlay0 when resolved, but for who started it", async () => {
    const { rows, spans } = await mountPanel({ comments: [comment("x1", 1), ...resolved(2)], openShelves })
    const row = rowWith(rows, ":5  alice")
    for (const text of [":5 ", "body of c0", "+1"]) {
      expect(fgOf(rows, spans, text, row)).toEqual(ints(theme.overlay0))
    }
    expect(fgOf(rows, spans, "alice", row)).toEqual(ints(authorColour("alice", null)))
  })

  test("keeps an open thread's colours when one is folded by hand", async () => {
    const open = [comment("u1", 5), comment("u2", 5, { inReplyTo: "u1" })]
    const { rows, spans } = await mountPanel({ comments: open, expandedThreadIds: new Set(["u1"]) })
    expect(rows[rowWith(rows, ":5  alice")]!.slice(3)).toMatch(/^▸ :5 {2}alice {2}body of u1\s+\+1$/)
    expect(fgOf(rows, spans, ":5 ")).toEqual(ints(theme.lavender))
    expect(fgOf(rows, spans, "alice")).toEqual(ints(authorColour("alice", null)))
    expect(fgOf(rows, spans, "body of u1")).toEqual(ints(theme.overlay1))
    expect(fgOf(rows, spans, "+1")).toEqual(ints(theme.overlay0))
  })

  test("marks what is unseen at its right edge", async () => {
    const { rows } = await mountPanel({ comments: resolved(2), openShelves, unseenIds: new Set(["c1"]) })
    expect(rows[rowWith(rows, ":5  alice")]).toMatch(/body of c0\s+\+1 ●$/)
  })

  test("is surface0 with a blue caret while highlighted, mantle and blank otherwise", async () => {
    const highlighted = await mountPanel({ comments: resolved(2), openShelves, highlightedIndex: 1 })
    const y = rowWith(highlighted.rows, ":5  alice")
    expect(highlighted.rows[y]!.slice(3, 5)).toBe("▸ ")
    expect(fgAt(highlighted.spans, 3, y)).toEqual(ints(theme.blue))
    expect(bgAt(highlighted.spans, highlighted.rows[y]!.indexOf("alice"), y)).toEqual(ints(theme.surface0))

    const other = await mountPanel({ comments: resolved(2), openShelves })
    const z = rowWith(other.rows, ":5  alice")
    expect(other.rows[z]!.slice(3, 5)).toBe("  ")
    expect(bgAt(other.spans, other.rows[z]!.indexOf("alice"), z)).toEqual(ints(theme.mantle))
  })
})

describe("the thread panel's shelf of resolved threads", () => {
  const comments = [
    comment("a1", 1, { isThreadResolved: true }),
    comment("b1", 2, { isThreadResolved: true, author: "bob" }),
    comment("c1", 3),
  ]
  const openShelves = new Set(["src/greet.ts"])

  test("is one row under the file's open threads, which says how many it holds and nothing of them", async () => {
    const { rows, spans } = await mountPanel({ comments })
    const shelf = shelfRow(rows)
    expect(rows[shelf]!.slice(3)).toBe("▸ ✓ 2 resolved")
    expect(rows[shelf - 1]!.trim()).toBe("")
    expect(rows[shelf - 2]).toContain("body of c1")
    expect(rows.join("\n")).not.toContain("body of a1")
    expect(rows.join("\n")).not.toContain("bob")
    expect(fgAt(spans, 3, shelf)).toEqual(ints(theme.overlay0))
    // Done is green; how many is said quietly.
    expect(fgAt(spans, rows[shelf]!.indexOf("✓"), shelf)).toEqual(ints(theme.green))
    expect(fgAt(spans, rows[shelf]!.indexOf("2 resolved"), shelf)).toEqual(ints(theme.overlay0))
    expect(bgAt(spans, 5, shelf)).toEqual(ints(theme.mantle))
  })

  test("is surface0 with its marker in blue while highlighted", async () => {
    const { rows, spans } = await mountPanel({ comments, highlightedIndex: 1 })
    const shelf = shelfRow(rows)
    expect(fgAt(spans, 3, shelf)).toEqual(ints(theme.blue))
    expect(bgAt(spans, rows[shelf]!.indexOf("resolved"), shelf)).toEqual(ints(theme.surface0))
  })

  test("opens to its threads, a row each with no blank row between them", async () => {
    const { rows } = await mountPanel({ comments, openShelves })
    const shelf = shelfRow(rows)
    expect(rows.slice(shelf, shelf + 3).map((row) => row.slice(3))).toEqual([
      "▾ ✓ 2 resolved",
      "  :1  alice  body of a1",
      "  :2  bob  body of b1",
    ])
  })

  test("parts a thread opened on it from the rows around by a blank row", async () => {
    const { rows } = await mountPanel({ comments, openShelves, expandedThreadIds: new Set(["a1"]) })
    const shelf = shelfRow(rows)
    expect(rows.slice(shelf, shelf + 6).map((row) => row.slice(3).replace(/\s+5m$/, ""))).toEqual([
      "▾ ✓ 2 resolved",
      "",
      "  :1  alice  ✓ resolved",
      "      body of a1",
      "",
      "  :2  bob  body of b1",
    ])
  })

  test("marks something unseen on it at its right edge", async () => {
    const { rows } = await mountPanel({ comments, unseenIds: new Set(["b1"]) })
    expect(rows[shelfRow(rows)]).toMatch(/✓ 2 resolved\s+●$/)
  })

  test("comes under its own file's header and threads when the panel shows all files", async () => {
    const other = comment("z1", 4, { filename: "src/util/format.ts", isThreadResolved: true })
    const { rows } = await mountPanel({ comments: [...comments, other], scopeFilename: null })
    expect(stack(rows)).toEqual([
      "src/greet.ts 1 open · 2 ✓",
      "",
      "▸ :3 alice 5m",
      " body of c1",
      "",
      "▸ ✓ 2 resolved",
      "",
      "",
      "src/util/format.ts 1 ✓",
      "",
      "▸ ✓ 1 resolved",
    ])
  })
})

describe("the thread panel's flash labels", () => {
  test("take the caret's cell on a comment row, on a folded thread's row and on a shelf's", async () => {
    const comments = [
      comment("a1", 1),
      comment("a2", 1, { inReplyTo: "a1", author: "bob" }),
      comment("z1", 9, { isThreadResolved: true, author: "carol" }),
    ]
    const flashLabels = new Map([["a2", "f"], ["z1", "gh"], ["resolved-shelf:src/greet.ts", "j"]])
    const { rows, spans } = await mountPanel({ comments, flashLabels, openShelves: new Set(["src/greet.ts"]) })
    const reply = rowWith(rows, "bob")
    expect(rows[reply]!.slice(3)).toMatch(/^f {5}bob/)
    expect(fgAt(spans, 3, reply)).toEqual(ints(colors.flashLabel))

    const shelf = shelfRow(rows)
    expect(rows[shelf]!.slice(3)).toBe("j ✓ 1 resolved")
    expect(fgAt(spans, 3, shelf)).toEqual(ints(colors.flashLabel))

    const folded = rowWith(rows, ":9  carol")
    expect(rows[folded]!.slice(3)).toMatch(/^gh:9 {2}carol/)
    expect(fgAt(spans, 3, folded)).toEqual(ints(colors.flashLabel))

    // The highlighted comment keeps its caret: only labelled rows lose it.
    expect(rows[rowWith(rows, ":1  alice")]!.slice(3, 5)).toBe("▸ ")
  })
})

describe("the thread panel's header", () => {
  test("names the file and counts its open and its resolved threads", async () => {
    const one = await mountPanel({ comments: [comment("a1", 1), comment("a2", 1, { inReplyTo: "a1" })] })
    expect(one.rows[0]!.trim()).toMatch(/^greet\.ts\s+1 open$/)
    expect(fgAt(one.spans, one.rows[0]!.indexOf("1 open"), 0)).toEqual(ints(theme.overlay0))

    const mixed = await mountPanel({ comments: [comment("a1", 1), comment("b1", 2), comment("c1", 3, { isThreadResolved: true })] })
    expect(mixed.rows[0]!.trim()).toMatch(/^greet\.ts\s+2 open · 1 resolved$/)

    const none = await mountPanel({ comments: [] })
    expect(none.rows[0]!.trim()).toMatch(/^greet\.ts\s+0 open$/)
  })

  test("shelves a thread GitHub hid with the resolved ones, its row saying why", async () => {
    const hidden = comment("h1", 4, { author: "bot", isThreadResolved: false, hidden: "outdated" })
    const { rows } = await mountPanel({ comments: [comment("a1", 1), hidden], openShelves: new Set(["src/greet.ts"]) })
    expect(rows[0]!.trim()).toMatch(/^greet\.ts\s+1 open · 1 resolved$/)
    expect(rows[shelfRow(rows)]!.slice(3)).toBe("▾ ✓ 1 resolved")
    expect(rows[rowWith(rows, ":4  bot")]).toMatch(/hidden: outdated\s*$/)
  })

  test("keeps an accepted filter beside the name", async () => {
    const { rows } = await mountPanel({ comments: [comment("a1", 1)], filter: "nit" })
    expect(rows[0]!.trim()).toMatch(/^greet\.ts {2}\/nit\s+1 open$/)
  })

  test("says Composing or Editing in place of the count", async () => {
    const composing = await mountPanel({ comments: [comment("a1", 1)], mode: "compose" })
    expect(composing.rows[0]!.trim()).toMatch(/^greet\.ts\s+Composing$/)
    const editing = await mountPanel({ comments: [comment("a1", 1)], mode: "edit", editingId: "a1" })
    expect(editing.rows[0]!.trim()).toMatch(/^greet\.ts\s+Editing$/)
  })
})

describe("the thread panel's key hints", () => {
  const plain = comment("a1", 3)
  const hunk = "@@ -1,3 +1,3 @@\n a\n-b\n+c"

  test("offer focus and close while unfocused", async () => {
    const { rows, spans } = await mountPanel({ comments: [plain] }, WIDE)
    expect(hintRow(rows)).toBe("Ctrl-l focus  Ctrl-t close")
    const y = rows.length - 1
    expect(fgAt(spans, rows[y]!.indexOf("Ctrl-l"), y)).toEqual(ints(theme.yellow))
    expect(fgAt(spans, rows[y]!.indexOf("focus"), y)).toEqual(ints(theme.subtext0))
  })

  test("offer a new comment and the way out on an empty panel", async () => {
    const { rows } = await mountPanel({ focused: true }, WIDE)
    expect(hintRow(rows)).toBe("n new  Ctrl-h diff  Ctrl-e expand  q close  g? more")
  })

  test("offer resuming a draft", async () => {
    const { rows } = await mountPanel({ focused: true, draft: "half a thought" }, WIDE)
    expect(hintRow(rows)).toBe("n draft  Ctrl-h diff  Ctrl-e expand  q close  g? more")
  })

  test("offer the thread keys, with code and image only when the highlighted comment has them", async () => {
    const bare = await mountPanel({ focused: true, comments: [plain] }, WIDE)
    expect(hintRow(bare.rows)).toBe(
      "n new  j/k nav  za fold  r reply  e edit  d del  x resolve  o open  Ctrl-h diff  Ctrl-e expand  q close  g? more"
    )

    const rich = await mountPanel(
      {
        focused: true,
        comments: [comment("a1", 3, { diffHunk: hunk, body: "![x](https://example.com/x.png)" })],
      },
      WIDE
    )
    expect(hintRow(rich.rows)).toBe(
      "n new  j/k nav  za fold  r reply  e edit  d del  x resolve  o open  c code  O image  Ctrl-h diff  Ctrl-e expand  q close  g? more"
    )
  })

  test("cut no hint short on a panel too narrow for them all: whole hints, then where the rest are", async () => {
    const { rows, spans } = await mountPanel({ focused: true, comments: [plain] }, 48)
    const y = rows.length - 1
    expect(rows[y]!.slice(2)).toBe("n new  j/k nav  za fold  r reply  g? more")
    expect(fgAt(spans, rows[y]!.indexOf("g?"), y)).toEqual(ints(theme.yellow))
    expect(fgAt(spans, rows[y]!.indexOf("more"), y)).toEqual(ints(theme.subtext0))
  })

  test("offer submit only in a PR, on a local or edited comment", async () => {
    const local = comment("a1", 3, { status: "local" })
    const edited = comment("a1", 3, { localEdit: "changed" })
    const submit = "o open  S submit  Ctrl-h"

    expect(hintRow((await mountPanel({ focused: true, appMode: "pr", comments: [local] }, WIDE)).rows)).toContain(submit)
    expect(hintRow((await mountPanel({ focused: true, appMode: "pr", comments: [edited] }, WIDE)).rows)).toContain(submit)
    expect(hintRow((await mountPanel({ focused: true, appMode: "local", comments: [local] }, WIDE)).rows)).not.toContain("S submit")
    expect(hintRow((await mountPanel({ focused: true, appMode: "pr", comments: [plain] }, WIDE)).rows)).not.toContain("S submit")
  })
})

describe("the thread panel's composer label", () => {
  const onLine3 = comment("a1", 3)

  test("says what is being written, and where", async () => {
    const cases: [Partial<ThreadPanelInput>, string][] = [
      [{ mode: "edit", editingId: "a1" }, "Editing comment"],
      [{ mode: "compose", note: true }, "Note @ greet.ts:3 — local only, never published"],
      [{ mode: "compose" }, "New thread @ greet.ts:3"],
      [{ mode: "compose", line: 8 }, "New comment @ greet.ts:8"],
      [{ mode: "compose", composeFilename: "src/other.ts" }, "New comment @ other.ts:3"],
    ]
    for (const [props, label] of cases) {
      const { rows } = await mountPanel({ comments: [onLine3], ...props }, WIDE)
      expect(rows[rowWith(rows, label)]!.trim()).toBe(label)
    }
  })
})

describe("the thread panel while a reply is written", () => {
  const thread = [comment("t1", 10), comment("t2", 10, { inReplyTo: "t1", author: "bob", body: "Done in the next push." })]
  const other = comment("u1", 20, { author: "carol" })
  const replying: Partial<ThreadPanelInput> = {
    comments: [...thread, other],
    mode: "compose",
    replyTarget: { root: thread[0]!, last: thread[1]! },
    highlightedIndex: 1,
  }

  test("the composer names the thread over a row quoting its last comment, both on its surface", async () => {
    const { rows, spans } = await mountPanel(replying)
    const label = rowWith(rows, "↳ alice's thread · greet.ts:10")
    expect(rows[label]!.trim()).toBe("↳ alice's thread · greet.ts:10")
    expect(rows[label + 1]!.trim()).toBe("> bob: Done in the next push.")
    expect(rows[label + 2]).toContain("Type a comment")
    expect(fgOf(rows, spans, "↳ ")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, " thread · ")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "> ")).toEqual(ints(theme.overlay1))
    expect(fgOf(rows, spans, ": Done in the next push.")).toEqual(ints(theme.overlay1))
    // Each author is named in the colour the thread above names them in.
    expect(fgOf(rows, spans, "alice's")).toEqual(fgOf(rows, spans, "alice "))
    expect(fgOf(rows, spans, "alice's")).toEqual(ints(authorColour("alice", null)))
    expect(fgAt(spans, rows[label + 1]!.indexOf("bob"), label + 1)).toEqual(fgOf(rows, spans, "bob "))
    expect(fgOf(rows, spans, "bob ")).toEqual(ints(authorColour("bob", null)))
    for (const y of [label, label + 1, label + 2]) expect(bgAt(spans, rows[label]!.indexOf("↳"), y)).toEqual(ints(theme.surface0))
    expect(rows[0]!.trim()).toMatch(/^greet\.ts\s+Replying$/)
  })

  test("cuts a long quote at the composer's edge rather than wrapping it", async () => {
    const long = { ...thread[1]!, body: "a remark that goes on ".repeat(8) }
    const { rows, spans } = await mountPanel({ ...replying, replyTarget: { root: thread[0]!, last: long } })
    const quote = rowWith(rows, "> bob: a remark")
    expect(rows[quote + 1]).toContain("Type a comment")
    expect(rows[quote]!.length).toBeLessThanOrEqual(WIDTH - 3)
    expect(bgAt(spans, WIDTH - 2, quote)).toEqual(ints(theme.mantle))
  })

  test("marks the whole thread, every row of it on surface0, with the caret once on its first comment", async () => {
    const { rows, spans } = await mountPanel(replying)
    const first = rowWith(rows, ":10  alice")
    expect(rows[first]!.slice(3, 5)).toBe("▸ ")
    expect(fgAt(spans, 3, first)).toEqual(ints(theme.blue))
    // Whichever comment `r` was pressed on, here the reply: its row has no caret of its own.
    expect(rows[first + 3]!.slice(3)).toMatch(/^ {7}bob\s+5m$/)
    // One block, the blank row between its comments included.
    expect(rows[first + 2]!.trim()).toBe("")
    for (const y of [first, first + 1, first + 2, first + 3, first + 4]) {
      expect(bgAt(spans, 3, y)).toEqual(ints(theme.surface0))
      expect(bgAt(spans, WIDTH - 4, y)).toEqual(ints(theme.surface0))
    }
    expect(bgAt(spans, 3, first + 5)).toEqual(ints(theme.mantle))
    const others = rowWith(rows, ":20  carol")
    expect(bgAt(spans, rows[others]!.indexOf("carol"), others)).toEqual(ints(theme.mantle))
    // It keeps its own colours.
    expect(fgOf(rows, spans, "bob")).toEqual(ints(authorColour("bob", null)))
    expect(fgOf(rows, spans, "body of t1")).toEqual(ints(theme.text))
  })

  test("dims a shelf and the threads it lists wholly, the green of done and their authors' colours included", async () => {
    const settled = comment("s1", 30, { author: "dave", isThreadResolved: true })
    const openShelves = new Set(["src/greet.ts"])
    const reading = await mountPanel({ ...replying, comments: [...thread, other, settled], openShelves, mode: "view", replyTarget: null })
    const shelf = shelfRow(reading.rows)
    expect(fgAt(reading.spans, reading.rows[shelf]!.indexOf("✓"), shelf)).toEqual(ints(theme.green))
    expect(fgOf(reading.rows, reading.spans, "dave")).toEqual(ints(authorColour("dave", null)))

    const { rows, spans } = await mountPanel({ ...replying, comments: [...thread, other, settled], openShelves })
    expect(fgAt(spans, rows[shelf]!.indexOf("✓"), shelf)).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "dave")).toEqual(ints(theme.overlay0))
    expect(rows.map((row) => row.replace("▸", " ")).slice(1, shelf + 2)).toEqual(reading.rows.map((row) => row.replace("▸", " ")).slice(1, shelf + 2))
  })

  test("a new comment dims nothing and leaves the highlight where it was", async () => {
    const composing = await mountPanel({ ...replying, replyTarget: null })
    const reading = await mountPanel({ ...replying, mode: "view", replyTarget: null })
    const threads = (rows: string[]) => rows.slice(1, rowWith(rows, "body of u1") + 1)
    expect(threads(composing.rows)).toEqual(threads(reading.rows))
    for (const text of [":20 ", "carol", "body of u1", "▸"]) {
      expect(fgOf(composing.rows, composing.spans, text)).toEqual(fgOf(reading.rows, reading.spans, text))
    }
    const highlighted = rowWith(composing.rows, "bob")
    expect(bgAt(composing.spans, composing.rows[highlighted]!.indexOf("bob"), highlighted)).toEqual(ints(theme.surface0))
  })

  test("dims the other threads to overlay0, what they say included", async () => {
    const { rows, spans } = await mountPanel(replying)
    const from = rowWith(rows, ":20  carol")
    // Its line and its author give up their colours too.
    for (const text of [":20 ", "carol", "5m"]) {
      expect(fgOf(rows, spans, text, from)).toEqual(ints(theme.overlay0))
    }
    // A body is blended toward the panel rather than recoloured, to a shade as dim as the rows around it.
    const dimmed = fgOf(rows, spans, "body of u1")!
    expect(dimmed).not.toEqual(fgOf(rows, spans, "body of t1")!)
    for (const channel of [0, 1, 2]) expect(Math.abs(dimmed[channel]! - ints(theme.overlay0)[channel]!)).toBeLessThan(16)
  })
})

describe("the thread panel's pickers", () => {
  const composing = { comments: [comment("a1", 3)], mode: "compose" as const }

  test("list the emoji a shortcode finds, the selected one marked", async () => {
    const { rows, spans } = await mountPanel({ ...composing, emojiPicker: { query: "smi", selectedIndex: 1, colonOffset: 0 } })
    const title = rowWith(rows, ":emoji")
    expect(fgOf(rows, spans, ":emoji")).toEqual(ints(theme.yellow))
    expect(rows[title + 1]).toMatch(/ {2}😄 {2}:smile:/)
    expect(rows[title + 2]).toMatch(/▸ 😃 {2}:smiley:/)
    expect(bgAt(spans, rows[title + 2]!.indexOf(":smiley:"), title + 2)).toEqual(ints(theme.surface0))
    expect(fgAt(spans, rows[title + 2]!.indexOf("▸"), title + 2)).toEqual(ints(theme.yellow))
    expect(rows[rowWith(rows, "↑↓ nav")]!.trim()).toBe("↑↓ nav  Tab/⏎ accept  Esc dismiss")
  })

  test("clamp the emoji selection to what was found", async () => {
    const { rows } = await mountPanel({ ...composing, emojiPicker: { query: "tada", selectedIndex: 5, colonOffset: 0 } })
    expect(rows[rowWith(rows, ":tada:")]).toContain("▸ 🎉")
  })

  test("say when no emoji matches", async () => {
    const { rows, spans } = await mountPanel({ ...composing, emojiPicker: { query: "zzzq", selectedIndex: 0, colonOffset: 0 } })
    expect(rows[rowWith(rows, "No emoji for :zzzq")]!.trim()).toBe("No emoji for :zzzq")
    expect(fgOf(rows, spans, "No emoji")).toEqual(ints(theme.overlay0))
  })

  test("clamp the mention selection to the names left", async () => {
    const { rows } = await mountPanel({
      ...composing,
      mentionPicker: { query: "bo", selectedIndex: 4, atOffset: 0 },
      mentionCandidates: ["alice", "bob"],
    })
    expect(rows[rowWith(rows, "@bob")]).toContain("▸ @bob")
  })

  test("say why the mention picker is empty", async () => {
    const cases: [Partial<ThreadPanelInput>, string][] = [
      [{ mentionPicker: { query: "", selectedIndex: 0, atOffset: 0 } }, "No participants to mention"],
      [{ mentionPicker: { query: "zed", selectedIndex: 0, atOffset: 0 }, mentionSearchQuery: "zed" }, "Searching GitHub for @zed…"],
      [{ mentionPicker: { query: "zed", selectedIndex: 0, atOffset: 0 }, mentionSearchQuery: "ze" }, "No match for @zed"],
    ]
    for (const [props, text] of cases) {
      const { rows, spans } = await mountPanel({ ...composing, ...props })
      expect(rows[rowWith(rows, text)]!.trim()).toBe(text)
      expect(fgOf(rows, spans, text)).toEqual(ints(theme.overlay0))
    }
  })
})

describe("the thread panel's empty state", () => {
  test("says the file has no comments yet", async () => {
    const { rows, spans } = await mountPanel({ comments: [] })
    const y = rowWith(rows, "No comments in this file yet.")
    expect(rows[y]!.indexOf("No comments")).toBe(3)
    expect(fgOf(rows, spans, "No comments")).toEqual(ints(theme.overlay0))
  })
})

describe("the human thread panel beside the agent panel's lean one (spec 121)", () => {
  test("keeps every author row and age, its files' counts, a folded thread's replies and its hints unfocused", async () => {
    const comments = [
      comment("h1", 3, { createdAt: minutesAgo(120) }),
      comment("h2", 3, { inReplyTo: "h1", body: "and another thing", createdAt: minutesAgo(5) }),
      comment("f1", 9, { author: "bob" }),
      comment("f2", 9, { inReplyTo: "f1" }),
    ]
    const { rows } = await mountPanel({ comments, scopeFilename: null, expandedThreadIds: new Set(["f1"]) }, WIDE)
    expect(rows[rowWith(rows, "src/greet.ts")]!.slice(3)).toMatch(/^src\/greet\.ts\s+2 open$/)
    // The same author twice is named twice, each comment with its own age.
    expect(rows[rowWith(rows, ":3  alice")]!).toMatch(/2h$/)
    expect(rows[rowWith(rows, "body of h1") + 2]!.slice(3)).toMatch(/^ {6}alice\s+5m$/)
    expect(rows[rowWith(rows, ":9  bob")]!).toMatch(/\+1$/)
    expect(hintRow(rows)).toBe("Ctrl-l focus  Ctrl-t close")
  })
})
