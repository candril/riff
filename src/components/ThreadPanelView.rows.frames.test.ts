import { test, expect, describe, afterEach } from "bun:test"
import { TextAttributes, type CliRenderer } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"
import { createThreadPanelIsland } from "../app/thread-panel"
import type { ThreadPanelInput } from "./thread-panel-model"
import { attributesAt, bgAt, fgAt, ints, mountRenderable } from "../testing/frame"
import { colors, theme } from "../theme"
import type { Comment } from "../types"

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

async function mountPanel(props: Partial<ThreadPanelInput> = {}, width = WIDTH) {
  await mounted?.dispose()
  mounted = await mountRenderable(
    (renderer) => {
      const island = createThreadPanelIsland(renderer as unknown as CliRenderer)
      island.update({
        comments: [],
        scopeFilename: "src/greet.ts",
        composeFilename: "src/greet.ts",
        line: 3,
        replyTarget: null,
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
      })
      return island.host
    },
    { width, height: HEIGHT }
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
/** The shelf's row, which the header's count of resolved threads is not. */
const shelfRow = (rows: string[]) => rows.findIndex((row, y) => y > 0 && /✓ \d+ resolved/.test(row))

describe("the thread panel's expanded thread", () => {
  const thread = [
    comment("r1", 3, { status: "local", localEdit: "body of r1, edited", createdAt: minutesAgo(3 * 24 * 60) }),
    comment("r2", 3, { inReplyTo: "r1", status: "pending", author: "bob", createdAt: minutesAgo(120) }),
    comment("r3", 3, { inReplyTo: "r1", status: "synced", author: "@you" }),
  ]

  test("heads the thread with its anchor row, and each comment with caret, author, an unsynced status and its age", async () => {
    const { rows } = await mountPanel({ comments: thread, editingId: "r1" })
    const anchor = rowWith(rows, "greet.ts:3")
    // Where, the state's sign, who started it and how many answered; the last comment's age keeps the right edge.
    expect(rows[anchor]!.slice(3)).toMatch(/^ {2}greet\.ts:3 {2}◌ @alice \+2\s+5m$/)
    expect(rows[anchor]!.length).toBe(WIDTH - 3)

    // Nothing parts the anchor from the first comment, nor one comment from the next.
    expect(rows[anchor + 1]!.slice(3)).toMatch(/^▸ @alice \[local\] \*edited \(editing\)\s+3d$/)
    expect(rows[anchor + 1]!.length).toBe(WIDTH - 3)
    expect(rows[anchor + 2]!.slice(3).trim()).toBe("body of r1, edited")
    expect(rows[anchor + 2]!.indexOf("body")).toBe(3 + 4)

    const reply = rowWith(rows, "@bob")
    expect(reply).toBe(anchor + 3)
    // A reply is two columns in, with nothing drawn to say so.
    expect(rows[reply]!.slice(3)).toMatch(/^ {4}@bob \[pending\]\s+2h$/)
    expect(rows[reply + 1]!.indexOf("body of r2")).toBe(3 + 2 + 4)

    // A synced comment says no status.
    const own = rowWith(rows, "@you")
    expect(rows[own]!.slice(3)).toMatch(/^ {4}@you\s+5m$/)
    expect(rows.join("\n")).not.toContain("[synced]")
    expect(rows.join("\n")).not.toContain("└")
    expect(rows.join("\n")).not.toContain("@@you")
  })

  test("leaves the file to a header when the panel shows all files", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, scopeFilename: null })
    const file = rowWith(rows, "src/greet.ts")
    expect(rows[file]!.slice(3)).toMatch(/^src\/greet\.ts\s+1 open$/)
    expect(rows[file]!.length).toBe(WIDTH - 3)
    expect(fgAt(spans, rows[file]!.indexOf("src/"), file)).toEqual(ints(theme.overlay0))
    expect(fgAt(spans, rows[file]!.indexOf("greet.ts"), file)).toEqual(ints(theme.text))
    expect(fgAt(spans, rows[file]!.indexOf("1 open"), file)).toEqual(ints(theme.overlay0))
    expect(rows[file + 1]!.slice(3)).toMatch(/^ {2}:3 {2}◌ @alice \+2\s+5m$/)
    expect(rows[0]).toContain("all files")
  })

  test("parts two threads by one blank row, and a second file's header from the thread above it", async () => {
    const comments = [comment("a1", 1), comment("b1", 2), comment("c1", 4, { filename: "src/util/format.ts" })]
    const scoped = await mountPanel({ comments: comments.slice(0, 2) })
    const second = rowWith(scoped.rows, "greet.ts:2")
    expect(scoped.rows[second - 1]!.trim()).toBe("")
    expect(scoped.rows[second - 2]).toContain("body of a1")

    const all = await mountPanel({ comments, scopeFilename: null })
    const header = rowWith(all.rows, "src/util/format.ts")
    expect(all.rows[header - 1]!.trim()).toBe("")
    expect(all.rows[header - 2]).toContain("body of b1")
    expect(all.rows[header + 1]).toContain(":4  ● @alice")
  })

  test("colours each status, the edit marks, the authors, the caret and the anchor's parts", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, editingId: "r1" })
    expect(fgOf(rows, spans, "[local]")).toEqual(ints(colors.commentLocal))
    expect(fgOf(rows, spans, "[pending]")).toEqual(ints(colors.commentPending))
    expect(fgOf(rows, spans, "*edited")).toEqual(ints(colors.commentPending))
    expect(fgOf(rows, spans, "(editing)")).toEqual(ints(theme.yellow))
    expect(fgOf(rows, spans, "@alice [local]")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, " 3d")).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "▸")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "greet.ts:3")).toEqual(ints(theme.subtext1))
    expect(fgOf(rows, spans, ":3 ")).toEqual(ints(theme.lavender))
    expect(fgOf(rows, spans, "◌")).toEqual(ints(colors.commentLocal))
    expect(fgOf(rows, spans, "@alice +2")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "+2")).toEqual(ints(theme.overlay1))
    expect(fgOf(rows, spans, " 5m", rowWith(rows, "greet.ts:3"))).toEqual(ints(theme.overlay0))
  })

  test("sets the highlighted comment on surface0, the others on mantle", async () => {
    const { rows, spans } = await mountPanel({ comments: thread, highlightedIndex: 1 })
    const reply = rowWith(rows, "@bob")
    expect(rows[reply]).toContain("▸ @bob")
    expect(bgAt(spans, rows[reply]!.indexOf("@bob"), reply)).toEqual(ints(theme.surface0))
    expect(bgAt(spans, rows[reply + 1]!.indexOf("body"), reply + 1)).toEqual(ints(theme.surface0))
    const root = rowWith(rows, "@alice")
    expect(rows[root]!.slice(3, 5)).toBe("  ")
    expect(bgAt(spans, rows[root]!.indexOf("@alice"), root)).toEqual(ints(theme.mantle))
  })

  test("signs the thread outdated on its anchor, and marks it unseen beside its age", async () => {
    const outdated = [comment("o1", 7, { outdated: true }), comment("o2", 7, { inReplyTo: "o1" })]
    const { rows, spans } = await mountPanel({ comments: outdated, unseenIds: new Set(["o2"]) })
    const anchor = rowWith(rows, "greet.ts:7")
    expect(rows[anchor]).toMatch(/greet\.ts:7 {2}⊘ @alice \+1\s+● 5m$/)
    expect(fgOf(rows, spans, "⊘")).toEqual(ints(theme.peach))
    expect(fgOf(rows, spans, "●")).toEqual(ints(theme.blue))
  })

  test("names a body's images and shows its reactions", async () => {
    const pictured = [
      comment("p1", 3, {
        body: "see\n\n![before](https://example.com/a.png)\n\n![after](https://example.com/b.png)",
        reactions: [{ content: "+1", count: 2, viewerHasReacted: false }],
      }),
      comment("p2", 3, { inReplyTo: "p1", body: "![shot](https://example.com/c.png)" }),
    ]
    const { rows, spans } = await mountPanel({ comments: pictured })
    const first = rowWith(rows, "▣ 1. before")
    expect(rows[first]!.indexOf("▣")).toBe(3 + 4)
    expect(rows[first + 1]!.trim()).toBe("▣ 2. after")
    expect(fgOf(rows, spans, "▣")).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "before")).toEqual(ints(theme.sapphire))

    // Straight under what the comment says and shows, above the reply.
    const reactions = rowWith(rows, "👍 2")
    expect(reactions).toBe(first + 2)
    expect(rows[reactions + 1]).toMatch(/^ {7}@alice\s+5m$/)
    expect(fgOf(rows, spans, "👍 2")).toEqual(ints(theme.subtext1))

    const single = rowWith(rows, "▣ shot")
    expect(rows[single]!.indexOf("▣")).toBe(3 + 2 + 4)
  })
})

describe("the thread panel's folded thread", () => {
  const resolved = (count: number, fields: Partial<Comment> = {}) =>
    Array.from({ length: count }, (_, i) =>
      comment(`c${i}`, 5, { inReplyTo: i === 0 ? undefined : "c0", isThreadResolved: i === 0 ? true : undefined, ...fields })
    )
  // A resolved thread is drawn only while its file's shelf is open.
  const openShelves = new Set(["src/greet.ts"])

  test("is one row: caret, sign, where, who, how many answered and how it starts", async () => {
    const { rows } = await mountPanel({ comments: [comment("x1", 1), ...resolved(3)], openShelves })
    const row = rowWith(rows, "greet.ts:5")
    expect(rows[row]!.slice(3)).toBe("  ✓ greet.ts:5  @alice +2  body of c0")
    expect(rows.filter((each) => each.includes("body of c0"))).toHaveLength(1)
    expect(rows.join("\n")).not.toContain("body of c1")
  })

  test("drops the count for a lone comment", async () => {
    const { rows } = await mountPanel({ comments: resolved(1), openShelves, highlightedIndex: 1 })
    expect(rows[rowWith(rows, "greet.ts:5")]!.slice(3)).toBe("▸ ✓ greet.ts:5  @alice  body of c0")
  })

  test("is one shade when resolved, so the open threads stand out", async () => {
    const { rows, spans } = await mountPanel({ comments: [comment("x1", 1), ...resolved(2)], openShelves })
    const row = rowWith(rows, "✓ greet.ts:5")
    for (const text of ["✓", "greet.ts:5", ":5 ", "@alice +1", "+1", "body of c0"]) {
      expect(fgOf(rows, spans, text, row)).toEqual(ints(theme.overlay0))
    }
  })

  test("keeps its colours when an open thread is folded by hand", async () => {
    const open = [comment("u1", 5), comment("u2", 5, { inReplyTo: "u1" })]
    const { rows, spans } = await mountPanel({ comments: open, expandedThreadIds: new Set(["u1"]) })
    expect(rows[rowWith(rows, "greet.ts:5")]!.slice(3)).toBe("▸ ● greet.ts:5  @alice +1  body of u1")
    expect(fgOf(rows, spans, "●")).toEqual(ints(colors.commentMarker))
    expect(fgOf(rows, spans, ":5 ")).toEqual(ints(theme.lavender))
    expect(fgOf(rows, spans, "@alice")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "body of u1")).toEqual(ints(theme.subtext0))
  })

  test("marks what is unseen at its right edge", async () => {
    const { rows } = await mountPanel({ comments: resolved(2), openShelves, unseenIds: new Set(["c1"]) })
    expect(rows[rowWith(rows, "greet.ts:5")]).toMatch(/body of c0\s+●$/)
  })

  test("is surface0 with a blue caret while highlighted, mantle and blank otherwise", async () => {
    const highlighted = await mountPanel({ comments: resolved(2), openShelves, highlightedIndex: 1 })
    const y = rowWith(highlighted.rows, "greet.ts:5")
    expect(highlighted.rows[y]!.slice(3, 5)).toBe("▸ ")
    expect(fgAt(highlighted.spans, 3, y)).toEqual(ints(theme.blue))
    expect(bgAt(highlighted.spans, highlighted.rows[y]!.indexOf("greet.ts"), y)).toEqual(ints(theme.surface0))

    const other = await mountPanel({ comments: resolved(2), openShelves })
    const z = rowWith(other.rows, "greet.ts:5")
    expect(other.rows[z]!.slice(3, 5)).toBe("  ")
    expect(bgAt(other.spans, other.rows[z]!.indexOf("greet.ts"), z)).toEqual(ints(theme.mantle))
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
    expect(rows.join("\n")).not.toContain("@bob")
    expect(fgAt(spans, 3, shelf)).toEqual(ints(theme.overlay0))
    expect(fgOf(rows, spans, "✓ 2 resolved")).toEqual(ints(theme.overlay0))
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
      "  ✓ greet.ts:1  @alice  body of a1",
      "  ✓ greet.ts:2  @bob  body of b1",
    ])
  })

  test("parts a thread opened on it from the rows around by a blank row", async () => {
    const { rows } = await mountPanel({ comments, openShelves, expandedThreadIds: new Set(["a1"]) })
    const shelf = shelfRow(rows)
    expect(rows.slice(shelf, shelf + 7).map((row) => row.slice(3).replace(/\s+5m$/, ""))).toEqual([
      "▾ ✓ 2 resolved",
      "",
      "  greet.ts:1  ✓ @alice",
      "  @alice",
      "    body of a1",
      "",
      "  ✓ greet.ts:2  @bob  body of b1",
    ])
  })

  test("marks something unseen on it at its right edge", async () => {
    const { rows } = await mountPanel({ comments, unseenIds: new Set(["b1"]) })
    expect(rows[shelfRow(rows)]).toMatch(/✓ 2 resolved\s+●$/)
  })

  test("comes under its own file's header and threads when the panel shows all files", async () => {
    const other = comment("z1", 4, { filename: "src/util/format.ts", isThreadResolved: true })
    const { rows } = await mountPanel({ comments: [...comments, other], scopeFilename: null })
    // Each row past the panel's inset, its runs of spaces drawn as one.
    const drawn = rows.filter((row) => row.trim() !== "").slice(1, -1).map((row) => row.slice(3).replace(/\s{2,}/g, " "))
    expect(drawn).toEqual([
      "src/greet.ts 1 open · 2 ✓",
      " :3 ● @alice 5m",
      "▸ @alice 5m",
      " body of c1",
      "▸ ✓ 2 resolved",
      "src/util/format.ts 1 ✓",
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
    const reply = rowWith(rows, "@bob")
    expect(rows[reply]!.slice(5)).toMatch(/^f @bob/)
    expect(fgAt(spans, 5, reply)).toEqual(ints(colors.flashLabel))

    const shelf = shelfRow(rows)
    expect(rows[shelf]!.slice(3)).toBe("j ✓ 1 resolved")
    expect(fgAt(spans, 3, shelf)).toEqual(ints(colors.flashLabel))

    const folded = rowWith(rows, "greet.ts:9")
    expect(rows[folded]!.slice(3)).toMatch(/^gh✓ greet\.ts:9/)
    expect(fgAt(spans, 3, folded)).toEqual(ints(colors.flashLabel))

    // The highlighted root keeps its caret: only labelled rows lose it.
    expect(rows[rowWith(rows, "▸ @alice")]!.slice(3, 5)).toBe("▸ ")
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

describe("the code under the highlighted thread", () => {
  const hunk = "@@ -8,3 +8,3 @@\n context\n   return now\n-  const old = 1\n+  const now = 2"
  const coded = [comment("c1", 10, { startLine: 9, diffHunk: hunk }), comment("c2", 10, { inReplyTo: "c1" })]
  const plain = comment("p1", 20)

  test("is drawn between its anchor and its first comment, on base across the stack, signed and numbered as the diff is", async () => {
    const { rows, spans } = await mountPanel({ comments: [...coded, plain] })
    const anchor = rowWith(rows, "greet.ts:9-10")
    expect(rows.slice(anchor + 1, anchor + 5).map((row) => row.slice(3))).toEqual([
      "   9     return now",
      "     -   const old = 1",
      "  10 +   const now = 2",
      expect.stringMatching(/^▸ @alice\s+5m$/),
    ])
    for (const y of [anchor + 1, anchor + 2, anchor + 3]) {
      expect(bgAt(spans, 3, y)).toEqual(ints(theme.base))
      expect(bgAt(spans, WIDTH - 4, y)).toEqual(ints(theme.base))
      // The panel's own inset stays mantle either side of the band.
      expect(bgAt(spans, 2, y)).toEqual(ints(theme.mantle))
      expect(bgAt(spans, WIDTH - 3, y)).toEqual(ints(theme.mantle))
    }
    expect(bgAt(spans, 3, anchor)).toEqual(ints(theme.mantle))
    expect(fgOf(rows, spans, "const old")).toEqual(ints(colors.removedFg))
    expect(fgOf(rows, spans, "- ")).toEqual(ints(colors.removedFg))
    expect(fgOf(rows, spans, "const now")).toEqual(ints(colors.addedFg))
    expect(fgOf(rows, spans, "return now")).toEqual(ints(theme.subtext1))
    expect(fgOf(rows, spans, " 9  ")).toEqual(ints(theme.overlay0))
  })

  test("cuts a long line at the stack's edge rather than wrapping it", async () => {
    const long = comment("l1", 4, { diffHunk: `@@ -4 +4 @@\n+${"wide ".repeat(40)}` })
    const { rows } = await mountPanel({ comments: [long] })
    const code = rowWith(rows, "4 + wide")
    expect(rows[code]!.length).toBeLessThanOrEqual(WIDTH - 3)
    expect(rows[code + 1]).toMatch(/▸ @alice/)
  })

  test("moves with the highlight, and the thread's line number is lavender and bold only while it is there", async () => {
    const on = await mountPanel({ comments: [...coded, plain] })
    const anchor = rowWith(on.rows, "greet.ts:9-10")
    const line = on.rows[anchor]!.indexOf(":9-10")
    expect(fgAt(on.spans, line, anchor)).toEqual(ints(theme.lavender))
    expect(attributesAt(on.spans, line, anchor)! & TextAttributes.BOLD).toBe(TextAttributes.BOLD)
    const otherAnchor = rowWith(on.rows, "greet.ts:20")
    expect(attributesAt(on.spans, on.rows[otherAnchor]!.indexOf(":20"), otherAnchor)! & TextAttributes.BOLD).toBe(0)

    const off = await mountPanel({ comments: [...coded, plain], highlightedIndex: 2 })
    expect(off.rows.join("\n")).not.toContain("const now")
    const moved = rowWith(off.rows, "greet.ts:9-10")
    expect(attributesAt(off.spans, off.rows[moved]!.indexOf(":9-10"), moved)! & TextAttributes.BOLD).toBe(0)
    const lit = rowWith(off.rows, "greet.ts:20")
    expect(fgAt(off.spans, off.rows[lit]!.indexOf(":20"), lit)).toEqual(ints(theme.lavender))
    expect(attributesAt(off.spans, off.rows[lit]!.indexOf(":20"), lit)! & TextAttributes.BOLD).toBe(TextAttributes.BOLD)
  })

  test("lights a dim resolved thread's line too while the highlight is on its row", async () => {
    const resolved = comment("s1", 3, { isThreadResolved: true })
    const { rows, spans } = await mountPanel({ comments: [resolved], openShelves: new Set(["src/greet.ts"]), highlightedIndex: 1 })
    const row = rowWith(rows, "greet.ts:3")
    expect(fgAt(spans, rows[row]!.indexOf(":3"), row)).toEqual(ints(theme.lavender))
    expect(fgAt(spans, rows[row]!.indexOf("greet.ts"), row)).toEqual(ints(theme.overlay0))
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
    expect(rows[label + 1]!.trim()).toBe("> @bob: Done in the next push.")
    expect(rows[label + 2]).toContain("Type a comment")
    expect(fgOf(rows, spans, "↳ alice's")).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "> @bob")).toEqual(ints(theme.overlay1))
    for (const y of [label, label + 1, label + 2]) expect(bgAt(spans, rows[label]!.indexOf("↳"), y)).toEqual(ints(theme.surface0))
    expect(rows[0]!.trim()).toMatch(/^greet\.ts\s+Replying$/)
  })

  test("cuts a long quote at the composer's edge rather than wrapping it", async () => {
    const long = { ...thread[1]!, body: "a remark that goes on ".repeat(8) }
    const { rows, spans } = await mountPanel({ ...replying, replyTarget: { root: thread[0]!, last: long } })
    const quote = rowWith(rows, "> @bob: a remark")
    expect(rows[quote + 1]).toContain("Type a comment")
    expect(rows[quote]!.length).toBeLessThanOrEqual(WIDTH - 3)
    expect(bgAt(spans, WIDTH - 2, quote)).toEqual(ints(theme.mantle))
  })

  test("marks the thread on its first row, which says it is being answered, and no comment in it", async () => {
    const { rows, spans } = await mountPanel(replying)
    const anchor = rowWith(rows, "greet.ts:10")
    expect(rows[anchor]!.slice(3)).toMatch(/^▸ greet\.ts:10 {2}● @alice \+1\s+replying$/)
    expect(fgAt(spans, 3, anchor)).toEqual(ints(theme.blue))
    expect(fgOf(rows, spans, "replying")).toEqual(ints(theme.blue))
    expect(bgAt(spans, rows[anchor]!.indexOf("greet.ts"), anchor)).toEqual(ints(theme.surface0))

    const reply = rowWith(rows, "@bob")
    expect(rows[reply]!.slice(3, 7)).toBe("    ")
    expect(bgAt(spans, rows[reply]!.indexOf("@bob"), reply)).toEqual(ints(theme.mantle))
    expect(fgOf(rows, spans, "@bob")).toEqual(ints(theme.blue))
  })

  test("dims the other threads to overlay0, what they say included", async () => {
    const { rows, spans } = await mountPanel(replying)
    const from = rowWith(rows, "greet.ts:20")
    for (const text of ["greet.ts:20", ":20 ", "●", "@carol", "@carol", "5m"]) {
      expect(fgOf(rows, spans, text, from)).toEqual(ints(theme.overlay0))
    }
    expect(fgOf(rows, spans, "@carol", from + 1)).toEqual(ints(theme.overlay0))
    // A body is blended toward the panel rather than recoloured, to a shade as dim as the rows around it.
    const dimmed = fgOf(rows, spans, "body of u1")!
    const plain = fgOf(rows, spans, "body of t1")!
    expect(dimmed).not.toEqual(plain)
    for (const channel of [0, 1, 2]) expect(Math.abs(dimmed[channel]! - ints(theme.overlay0)[channel]!)).toBeLessThan(24)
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
