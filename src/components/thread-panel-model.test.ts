import { describe, expect, test } from "bun:test"
import {
  caretContent,
  displayAuthor,
  formatTimeAgo,
  textOf,
  threadPanelModel,
  visibleOverlayCommentIds,
  type ThreadPanelInput,
} from "./thread-panel-model"
import { emptyPickerMessage } from "./thread-panel-picker"
import { threadTextWidth } from "./thread-rows-estimate"
import { colors, theme } from "../theme"
import type { Comment } from "../types"
import { authorColour } from "./author-colour"
import { shelfId } from "../utils/threads"

const NOW = Date.parse("2026-10-21T12:00:00Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function comment(id: string, line: number, fields: Partial<Comment> = {}): Comment {
  return {
    id,
    filename: "src/greet.ts",
    line,
    side: "RIGHT",
    body: `body of ${id}`,
    createdAt: ago(5 * MINUTE),
    status: "synced",
    author: "alice",
    ...fields,
  }
}

function model(input: Partial<ThreadPanelInput> = {}) {
  return threadPanelModel({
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
    width: 48,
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
    now: NOW,
    ...input,
  })
}

/** The file's shelf of resolved threads, opened, so they are drawn as rows. */
const SHELF_OPEN = new Set(["src/greet.ts"])
const SHELF = shelfId("src/greet.ts")
const byKey = (m: ReturnType<typeof model>, key: string) => m.threads.find((thread) => thread.key === key)!

const many = (count: number) => Array.from({ length: count }, (_, i) => comment(`c${i}`, i + 1))
const keys = (m: ReturnType<typeof model>) => m.threads.map((thread) => thread.key)

describe("the thread panel's window", () => {
  test("starts two threads above the highlight", () => {
    const m = model({ comments: many(40), highlightedIndex: 10 })
    expect(keys(m)[0]).toBe("c8")
    expect(m.window.before).toBe(8)
  })

  test("does not start above the first thread", () => {
    const m = model({ comments: many(40), highlightedIndex: 1 })
    expect(keys(m)[0]).toBe("c0")
    expect(m.window.before).toBe(0)
  })

  test("mounts 24 threads, or 80 when widened, and counts the rest after", () => {
    const narrow = model({ comments: many(100) })
    expect(narrow.threads).toHaveLength(24)
    expect(narrow.window.after).toBe(76)

    const wide = model({ comments: many(100), expanded: true })
    expect(wide.threads).toHaveLength(80)
    expect(wide.window.after).toBe(20)
  })

  test("is the window flash labels", () => {
    // Every third thread is a resolved pair on the shelf, which is open: each
    // is folded to a row, except one that `za` opened. The rest are open pairs.
    const comments = Array.from({ length: 40 }, (_, i) => {
      const resolved = i % 3 === 0
      return [
        comment(`t${i}`, i + 1, { isThreadResolved: resolved }),
        comment(`t${i}r`, i + 1, { inReplyTo: `t${i}`, isThreadResolved: resolved }),
      ]
    }).flat()
    const expandedThreadIds = new Set(["t33"])
    const m = model({ comments, highlightedIndex: 50, expandedThreadIds, openShelves: SHELF_OPEN })
    const drawn = m.threads.flatMap((thread) =>
      thread.row ? [thread.key] : thread.comments.map((c) => c.key)
    )
    expect(drawn).toContain(SHELF)
    expect(drawn).toContain("t0")
    expect(byKey(m, "t33").comments).toHaveLength(2)
    expect(
      visibleOverlayCommentIds(comments, { toggledThreadIds: expandedThreadIds, openShelves: SHELF_OPEN }, 50, false, { textWidth: threadTextWidth(48), viewportRows: 0, grouped: false })
    ).toEqual(drawn)
  })
})

/** What a comment's notes read as, without the space that parts them from its author. */
const said = (notes: Parameters<typeof textOf>[0]) => textOf(notes).trimStart()

/** The blank rows over an item: over its one row, or over its first comment. */
const gapOf = (thread: ReturnType<typeof model>["threads"][number]) => thread.row?.gap ?? thread.comments[0]!.gap

describe("the thread panel's threads", () => {
  const replies = [comment("r1", 3), comment("r2", 3, { inReplyTo: "r1", author: "bob" })]
  const resolved = replies.map((c) => ({ ...c, isThreadResolved: c.id === "r1" }))

  test("an open thread is its comments and no row of its own: the first says the line in the gutter, a reply starts in the same column under a blank row", () => {
    const m = model({ comments: replies })
    const [thread] = m.threads
    expect(thread).toMatchObject({ file: null, row: null })
    expect(thread!.comments.map((c) => [c.key, c.gap, c.gutter, c.author, c.bodyIndent])).toEqual([
      ["r1", 0, ":3  ", "alice", 6],
      ["r2", 1, "    ", "bob", 6],
    ])
    expect(m.threadSizes).toEqual([2])
  })

  test("a folded thread is one row: its line, who started it, how it starts and how many replies the fold hides", () => {
    const m = model({ comments: [comment("x1", 1), ...resolved], openShelves: SHELF_OPEN })
    expect(m.threads.map((thread) => thread.key)).toEqual(["x1", SHELF, "r1"])
    expect(m.threads.map((thread) => thread.comments.length)).toEqual([1, 0, 0])
    expect(m.threadSizes).toEqual([1, 1, 1])
    expect(byKey(m, "r1").row).toMatchObject({ shelf: null, gutter: ":3  ", author: "alice", preview: "body of r1", replies: "+1" })
    expect(byKey(model({ comments: resolved.slice(0, 1), openShelves: SHELF_OPEN }), "r1").row!.replies).toBeNull()
  })

  test("expandedThreadIds flips a thread's default fold", () => {
    const unfolded = model({ comments: resolved, expandedThreadIds: new Set(["r1"]), openShelves: SHELF_OPEN })
    expect(unfolded.threadSizes).toEqual([1, 2])
    expect(model({ comments: replies, expandedThreadIds: new Set(["r1"]) }).threadSizes).toEqual([1])
  })

  test("a file's resolved threads are behind one row, its shelf, until that is opened", () => {
    const comments = [comment("x1", 9), ...resolved, comment("s1", 4, { isThreadResolved: true })]
    const closed = model({ comments })
    expect(closed.threads.map((thread) => thread.key)).toEqual(["x1", SHELF])
    expect(closed.threads[1]!.row).toMatchObject({
      shelf: "2 resolved",
      caret: "▸ ",
      caretFg: theme.overlay0,
      highlighted: false,
      gap: 1,
      gutter: "",
    })
    expect(closed.threadSizes).toEqual([1, 1])

    const opened = model({ comments, openShelves: SHELF_OPEN, highlightedIndex: 1 })
    expect(opened.threads.map((thread) => thread.key)).toEqual(["x1", SHELF, "r1", "s1"])
    expect(opened.threads[1]!.row).toMatchObject({ caret: "▾ ", caretFg: theme.blue, highlighted: true })
    // The threads it lists sit straight under it.
    expect(opened.threads.map(gapOf)).toEqual([0, 1, 0, 0])
  })

  test("a shelf says when something unseen is on it", () => {
    expect(model({ comments: resolved, unseenIds: new Set(["r2"]) }).threads[0]!.row!.unseen).toBe(true)
    expect(model({ comments: resolved }).threads[0]!.row!.unseen).toBe(false)
  })

  test("the gutter is as wide as the file's widest line, in every thread of the file, the shelved ones too", () => {
    const comments = [
      comment("a1", 3),
      comment("b1", 120, { startLine: 110, isThreadResolved: true }),
      comment("c1", 45),
      comment("c2", 45, { inReplyTo: "c1" }),
    ]
    const m = model({ comments, openShelves: SHELF_OPEN })
    // `:110-120` and the two columns after it.
    expect(byKey(m, "a1").comments[0]).toMatchObject({ gutter: ":3        ", bodyIndent: 12 })
    expect(byKey(m, "c1").comments.map((c) => [c.gutter, c.bodyIndent])).toEqual([
      [":45       ", 12],
      ["          ", 12],
    ])
    expect(byKey(m, "b1").row!.gutter).toBe(":110-120  ")
    // The same while the shelf is shut and the widest line is not drawn.
    expect(byKey(model({ comments }), "a1").comments[0]!.gutter).toBe(":3        ")
  })

  test("every file's threads share one gutter, as wide as the widest line among them", () => {
    const comments = [comment("a1", 1200), comment("z1", 7, { filename: "src/zeta.ts" })]
    const m = model({ comments, scopeFilename: null })
    expect(byKey(m, "a1").comments[0]!.gutter).toBe(":1200  ")
    expect(byKey(m, "z1").comments[0]!.gutter).toBe(":7     ")
  })

  test("says a range by both its ends", () => {
    expect(model({ comments: [comment("m1", 14, { startLine: 10 })] }).threads[0]!.comments[0]!.gutter).toBe(":10-14  ")
    expect(model({ comments: [comment("m1", 14, { startLine: 14 })] }).threads[0]!.comments[0]!.gutter).toBe(":14  ")
  })

  test("names an author bare, and one written here as you", () => {
    const author = (value: string | undefined) => model({ comments: [comment("a1", 1, { author: value })] }).threads[0]!.comments[0]!.author
    expect(author("alice")).toBe("alice")
    expect(author("@you")).toBe("you")
    expect(author(undefined)).toBe("you")
  })

  test("says what is out of the ordinary in words, and nothing of an ordinary comment", () => {
    const notes = (fields: Partial<Comment>, input: Partial<ThreadPanelInput> = {}) =>
      byKey(model({ comments: [comment("n1", 1, fields)], ...input }), "n1").comments[0]!.notes
    expect(notes({})).toEqual([])
    expect(said(notes({ outdated: true }))).toBe("⊘ outdated")
    expect(said(notes({ status: "local" }))).toBe("◌ local")
    expect(said(notes({ status: "pending" }))).toBe("◌ pending")
    expect(said(notes({ localEdit: "new body" }))).toBe("edited")
    expect(said(notes({}, { mode: "edit", editingId: "n1" }))).toBe("editing")
    // Two spaces part each from the one before, and the first from the author.
    expect(textOf(notes({ outdated: true, status: "local", localEdit: "new body" }))).toBe("  ⊘ outdated  ◌ local  edited")
    const opened = { openShelves: SHELF_OPEN, expandedThreadIds: new Set(["n1"]) }
    expect(said(notes({ isThreadResolved: true }, opened))).toBe("✓ resolved")
  })

  test("colours each note by what it says: outdated peach, not yet on GitHub yellow, done green, the rest quiet", () => {
    const colours = (fields: Partial<Comment>, input: Partial<ThreadPanelInput> = {}) =>
      byKey(model({ comments: [comment("n1", 1, fields)], ...input }), "n1")
        .comments[0]!.notes.filter((note) => note.text.trim() !== "")
        .map((note) => [note.text, note.fg])
    expect(colours({ outdated: true })).toEqual([["⊘ outdated", theme.peach]])
    expect(colours({ status: "local" })).toEqual([["◌ local", theme.yellow]])
    expect(colours({ status: "pending" })).toEqual([["◌ pending", theme.yellow]])
    expect(colours({ localEdit: "new body" }, { mode: "edit", editingId: "n1" })).toEqual([
      ["edited", theme.overlay1],
      ["editing", theme.overlay1],
    ])
    const opened = { openShelves: SHELF_OPEN, expandedThreadIds: new Set(["n1"]) }
    expect(colours({ isThreadResolved: true }, opened)).toEqual([["✓", theme.green], [" resolved", theme.overlay1]])
  })

  test("names each author in their own colour, the same in every row, and the viewer in green", () => {
    const comments = [
      comment("a1", 1),
      comment("a2", 1, { inReplyTo: "a1", author: "bob" }),
      comment("a3", 1, { inReplyTo: "a1", author: "@you" }),
      comment("b1", 5, { author: "bob", isThreadResolved: true }),
      comment("c1", 9, { author: "carol" }),
    ]
    const m = model({ comments, openShelves: SHELF_OPEN, expandedThreadIds: new Set(["c1"]) })
    expect(byKey(m, "a1").comments.map((c) => c.authorFg)).toEqual([
      authorColour("alice", null),
      authorColour("bob", null),
      theme.green,
    ])
    // A resolved thread's row and a folded one name their author as the open comments do.
    expect(byKey(m, "b1").row).toMatchObject({ authorFg: authorColour("bob", null), muted: true, dim: false })
    expect(byKey(m, "c1").row).toMatchObject({ authorFg: authorColour("carol", null), muted: false })
    // Once riff knows who is reading, their own login is theirs wherever it stands.
    const mine = model({ comments, viewer: "bob" })
    expect(byKey(mine, "a1").comments.map((c) => c.authorFg)).toEqual([authorColour("alice", null), theme.green, theme.green])
    // …and named as one person, whether the comment was synced under their login or written here.
    expect(byKey(mine, "a1").comments.map((c) => c.author)).toEqual(["alice", "you", "you"])
  })

  test("says a thread's state once, on its first comment", () => {
    const outdated = [comment("o1", 7, { outdated: true }), comment("o2", 7, { inReplyTo: "o1", status: "local" })]
    expect(model({ comments: outdated }).threads[0]!.comments.map((c) => said(c.notes))).toEqual(["⊘ outdated", "◌ local"])
  })

  test("times each comment and marks the ones that are unseen", () => {
    const aged = [comment("r1", 3, { createdAt: ago(3 * DAY) }), comment("r2", 3, { inReplyTo: "r1", createdAt: ago(2 * HOUR) })]
    const rows = model({ comments: aged, unseenIds: new Set(["r2"]) }).threads[0]!.comments
    expect(rows.map((c) => [c.time, c.unseen])).toEqual([["3d", false], ["2h", true]])
  })

  test("only a resolved thread's row is muted, and nothing is dim while the panel is read", () => {
    const row = (comments: Comment[], expanded: string[] = []) =>
      byKey(model({ comments, expandedThreadIds: new Set(expanded), openShelves: SHELF_OPEN }), "r1").row!
    expect(row(resolved)).toMatchObject({ muted: true, dim: false })
    expect(row(replies, ["r1"])).toMatchObject({ muted: false, dim: false })
    expect(byKey(model({ comments: resolved, expandedThreadIds: new Set(["r1"]), openShelves: SHELF_OPEN }), "r1").comments[0]!.dim).toBe(false)
  })

  test("a folded thread previews the first line that says anything, cut to the row", () => {
    const preview = (body: string, width = 80) =>
      model({ comments: [comment("p1", 1, { body })], expandedThreadIds: new Set(["p1"]), width }).threads[0]!.row!.preview
    expect(preview("\n\n  nit: trailing space\nmore")).toBe("nit: trailing space")
    expect(preview("![shot](https://example.com/s.png)\nsee above")).toBe("see above")
    const cut = preview("a remark that runs well past what a narrow panel has room for", 48)!
    expect(cut.endsWith("…")).toBe(true)
    // The stack's 42 columns, less the caret, the gutter of `:1`, the author and the two spaces after.
    expect(Bun.stringWidth(cut)).toBeLessThanOrEqual(42 - 2 - 4 - 5 - 2)
  })

  test("flags a folded thread with something unseen in it", () => {
    const folded = { comments: replies, expandedThreadIds: new Set(["r1"]) }
    expect(model({ ...folded, unseenIds: new Set(["r2"]) }).threads[0]!.row!.unseen).toBe(true)
    expect(model(folded).threads[0]!.row!.unseen).toBe(false)
  })

  test("parts threads by one blank row, but not a folded one from the folded one above", () => {
    const comments = [comment("a1", 1), comment("b1", 2), comment("c1", 3), comment("d1", 4)]
    const m = model({ comments, expandedThreadIds: new Set(["b1", "c1"]) })
    expect(m.threads.map(gapOf)).toEqual([0, 1, 0, 1])
  })

  test("heads each file's threads once when unscoped: one blank row under a header, two over every header but the first", () => {
    const comments = [
      comment("a1", 1),
      comment("a2", 9, { isThreadResolved: true }),
      comment("b1", 2, { filename: "src/util/format.ts" }),
    ]
    const m = model({ comments, scopeFilename: null })
    expect(m.threads.map((thread) => thread.file)).toEqual([
      {
        gap: 0,
        dir: "src/",
        name: "greet.ts",
        // What is still open a step under the name, what is done in green.
        counts: [
          { text: "1 open", fg: theme.subtext0 },
          { text: " · ", fg: theme.overlay0 },
          { text: "1 ✓", fg: theme.green },
        ],
      },
      null,
      { gap: 2, dir: "src/util/", name: "format.ts", counts: [{ text: "1 open", fg: theme.subtext0 }] },
    ])
    expect(m.threads.map(gapOf)).toEqual([1, 1, 1])
    expect(m.threadSizes).toEqual([2, 1, 2])
    // The shelf of a file with nothing open sits under the header as a thread would.
    const settled = model({ comments: comments.slice(1, 2), scopeFilename: null }).threads[0]!
    expect(settled).toMatchObject({ key: SHELF, file: { counts: [{ text: "1 ✓", fg: theme.green }] }, row: { gap: 1 } })
  })

  test("cuts a file header's directories from the left where the row is too narrow", () => {
    const deep = comment("a1", 1, { filename: "packages/app/src/features/inline/greet.ts" })
    const file = (width: number) => model({ comments: [deep], scopeFilename: null, width }).threads[0]!.file!
    expect(file(80).dir).toBe("packages/app/src/features/inline/")
    expect(file(48).dir).toBe("…/app/src/features/inline/")
    expect(file(40).dir).toBe("…/features/inline/")
    expect(file(26).dir).toBe("…/")
    expect(file(20)).toMatchObject({ dir: "", name: "greet.ts" })
  })

  test("the highlighted comment carries the caret, and no other", () => {
    const rows = model({ comments: replies, highlightedIndex: 1 }).threads[0]!.comments
    expect(rows.map((c) => [c.highlighted, c.caret, c.caretFg])).toEqual([
      [false, "  ", theme.overlay0],
      [true, "▸ ", theme.blue],
    ])
  })

  test("a highlighted folded thread carries the caret", () => {
    const row = byKey(model({ comments: resolved, openShelves: SHELF_OPEN, highlightedIndex: 1 }), "r1").row
    expect(row).toMatchObject({ caret: "▸ ", caretFg: theme.blue, highlighted: true })
    const other = byKey(model({ comments: resolved, openShelves: SHELF_OPEN }), "r1").row
    expect(other).toMatchObject({ caret: "  ", caretFg: theme.overlay0, highlighted: false })
  })

  test("a flash label takes the caret's place on a comment, on a folded thread and on a shelf", () => {
    const flashLabels = new Map([["r1", "f"], ["z1", "gh"], [SHELF, "j"]])
    const comments = [...replies, comment("z1", 9, { isThreadResolved: true })]
    const m = model({ comments, flashLabels, openShelves: SHELF_OPEN })
    expect(m.threads[0]!.comments[0]).toMatchObject({ caret: "f ", caretFg: colors.flashLabel, highlighted: true })
    expect(m.threads[0]!.comments[1]).toMatchObject({ caret: "  ", caretFg: theme.overlay0 })
    expect(byKey(m, SHELF).row).toMatchObject({ caret: "j ", caretFg: colors.flashLabel })
    expect(byKey(m, "z1").row).toMatchObject({ caret: "gh", caretFg: colors.flashLabel })
  })

  test("lifts images out of the body and keeps reactions", () => {
    const reactions = [{ content: "+1" as const, count: 1, viewerHasReacted: true }]
    const comments = [comment("a1", 1, { body: "look\n\n![shot](https://example.com/s.png)", reactions })]
    const [row] = model({ comments }).threads[0]!.comments
    expect(row!.bodyText.trim()).toBe("look")
    expect(row!.images).toEqual([{ label: "shot", url: "https://example.com/s.png" }])
    expect(row!.reactions).toEqual(reactions)
  })

  test("is empty without comments", () => {
    expect(model().empty).toBe(true)
    expect(model({ comments: many(1) }).empty).toBe(false)
  })
})

describe("the thread panel's header", () => {
  test("names the file, the filter and the count", () => {
    expect(model({ comments: many(1), filter: "nit" }).header).toEqual({
      label: "greet.ts",
      filterText: "nit",
      filterInput: false,
      note: null,
      noteFg: colors.secondary,
      right: "1 open",
      labelFg: colors.textMuted,
      rightFg: theme.overlay0,
    })
    expect(model({ comments: many(2), focused: true, scopeFilename: null }).header).toMatchObject({
      label: "all files",
      filterText: null,
      right: "2 open",
      labelFg: colors.primary,
    })
  })

  test("counts the threads still open and the resolved ones, not their comments", () => {
    const right = (comments: Comment[], input: Partial<ThreadPanelInput> = {}) => model({ comments, ...input }).header.right
    const open = [comment("o1", 1), comment("o2", 1, { inReplyTo: "o1" }), comment("p1", 2, { outdated: true })]
    const resolved = [comment("r1", 3, { isThreadResolved: true }), comment("r2", 3, { inReplyTo: "r1" })]
    expect(right([])).toBe("0 open")
    expect(right(open)).toBe("2 open")
    expect(right([...open, ...resolved])).toBe("2 open · 1 resolved")
    expect(right(resolved)).toBe("0 open · 1 resolved")
    // The same whether the shelf is open or shut.
    expect(right([...open, ...resolved], { openShelves: SHELF_OPEN })).toBe("2 open · 1 resolved")
  })

  test("counts a thread GitHub hid as closed, as its web folds it away with the resolved ones", () => {
    const right = (comments: Comment[]) => model({ comments }).header.right
    const hidden = [comment("h1", 3, { hidden: "outdated", isThreadResolved: false }), comment("h2", 3, { inReplyTo: "h1" })]
    expect(right([comment("o1", 1), ...hidden])).toBe("1 open · 1 resolved")
  })

  test("says why a hidden thread is closed, folded and opened, and that it is resolved only when it is", () => {
    const shelved = (fields: Partial<Comment>) => model({ comments: [comment("h1", 1, fields)], openShelves: SHELF_OPEN })
    const folded = byKey(shelved({ hidden: "outdated", isThreadResolved: false }), "h1")
    expect(said(folded.row!.status!)).toBe("hidden: outdated")
    const notes = (fields: Partial<Comment>) =>
      byKey(model({ comments: [comment("h1", 1, fields)], openShelves: SHELF_OPEN, expandedThreadIds: new Set(["h1"]) }), "h1").comments[0]!.notes
    expect(said(notes({ hidden: "duplicate", isThreadResolved: false }))).toBe("hidden: duplicate")
    expect(textOf(notes({ hidden: "outdated", isThreadResolved: true }))).toBe("  ✓ resolved  hidden: outdated")
  })

  test("leaves the PR's conversation out of the threads it counts, and counts its comments where there is nothing else", () => {
    const entry = (id: string) => comment(id, 0, { filename: "", conversation: { kind: "comment", githubId: 1 } })
    const right = (comments: Comment[]) => model({ comments, scopeFilename: null }).header.right
    expect(right([entry("conversation-1"), comment("o1", 1)])).toBe("1 open")
    expect(right([entry("conversation-1")])).toBe("1 comment")
    expect(right([entry("conversation-1"), entry("conversation-2")])).toBe("2 comments")
  })

  test("drops the count while the filter is typed, and says what the composer does", () => {
    expect(model({ filterInput: true }).header.right).toBeNull()
    expect(model({ mode: "compose" }).header.right).toBe("Composing")
    expect(model({ mode: "edit" }).header.right).toBe("Editing")
  })

  test("says when the open-only toggle is on and how many threads it hides, in the filter's colour", () => {
    const header = model({ comments: many(2), filter: "nit", openOnly: { hidden: 3 } }).header
    expect(header.note).toBe("open only · 3 hidden")
    expect(header.noteFg).toBe(colors.secondary)
    expect(header.filterText).toBe("nit")
    // The count is what is shown, not what there is.
    expect(header.right).toBe("2 open")
    expect(model({ comments: many(2), openOnly: { hidden: 0 } }).header.note).toBe("open only · 0 hidden")
    expect(model({ comments: many(2) }).header.note).toBeNull()
  })

  test("the agent panel names the linked opencode session, its title cut short, after the open-only note", () => {
    const agent = (session: string | null, input: Partial<ThreadPanelInput> = {}) =>
      model({ comments: many(1), scopeFilename: null, agent: { statuses: new Map(), session }, ...input }).header
    expect(agent("Rename best to max")).toMatchObject({ label: "agent threads", note: "oc: Rename best to max" })
    expect(agent("Rename best to max in largest and smallest").note).toBe("oc: Rename best to max in l…")
    expect(agent("x", { openOnly: { hidden: 2 } }).note).toBe("open only · 2 hidden · oc: x")
    expect(agent(null).note).toBeNull()
  })
})

describe("the thread panel's empty text", () => {
  test("says the toggle hides every thread, and how to show them", () => {
    const m = model({ openOnly: { hidden: 2 } })
    expect(m.empty).toBe(true)
    expect(m.emptyText).toBe("No open threads · H shows all")
  })

  test("stays as it was when there are no threads to hide", () => {
    expect(model().emptyText).toBe("No comments in this file yet.")
    expect(model({ openOnly: { hidden: 0 } }).emptyText).toBe("No comments in this file yet.")
  })
})

describe("the thread panel's composer", () => {
  const onLine3 = [comment("a1", 3)]
  const label = (input: Partial<ThreadPanelInput>) => textOf(model({ comments: onLine3, mode: "compose", ...input }).composer!.label)

  test("is absent outside compose and edit", () => {
    expect(model().composer).toBeNull()
  })

  test("labels what is written and where", () => {
    expect(model({ mode: "edit" }).composer).toEqual({
      mode: "edit",
      label: [{ text: "Editing comment", fg: theme.blue }],
      quote: null,
    })
    expect(label({ note: true })).toBe("Note @ greet.ts:3 — local only, never published")
    expect(label({})).toBe("New thread @ greet.ts:3")
    expect(label({ line: 4 })).toBe("New comment @ greet.ts:4")
    expect(label({ composeFilename: "src/other.ts" })).toBe("New comment @ other.ts:3")
    expect(label({ comments: [] })).toBe("New comment @ greet.ts:3")
  })
})

describe("the thread panel while a reply is written", () => {
  const thread = [
    comment("t1", 10, { startLine: 8 }),
    comment("t2", 10, { inReplyTo: "t1", author: "bob", body: "\nDone in the next push.\nSee the commit." }),
  ]
  const other = comment("u1", 20, { author: "carol" })
  const settled = comment("s1", 30, { isThreadResolved: true })
  const replying = (input: Partial<ThreadPanelInput> = {}) =>
    model({
      comments: [...thread, other, settled],
      mode: "compose",
      replyTarget: { root: thread[0]!, last: thread[1]! },
      highlightedIndex: 1,
      ...input,
    })

  test("the composer names the thread by who started it and where, and quotes the comment the reply follows", () => {
    const composer = replying().composer!
    expect(textOf(composer.label)).toBe("↳ alice's thread · greet.ts:8-10")
    expect(textOf(composer.quote!)).toBe("> bob: Done in the next push.")
    expect(replying().header.right).toBe("Replying")
  })

  test("the composer names each author in the colour the thread above names them in", () => {
    const composer = replying().composer!
    expect(composer.label).toEqual([
      { text: "↳ ", fg: theme.blue },
      { text: "alice's", fg: authorColour("alice", null) },
      { text: " thread · greet.ts:8-10", fg: theme.blue },
    ])
    expect(composer.quote).toEqual([
      { text: "> ", fg: theme.overlay1 },
      { text: "bob", fg: authorColour("bob", null) },
      { text: ": Done in the next push.", fg: theme.overlay1 },
    ])
    const m = replying()
    expect(byKey(m, "t1").comments.map((c) => c.authorFg)).toEqual([composer.label[1]!.fg, composer.quote![1]!.fg])
  })

  test("a thread written here is the reader's own, in the viewer's green", () => {
    const mine = { ...thread[0]!, author: "@you" }
    const composer = replying({ replyTarget: { root: mine, last: mine } }).composer!
    expect(textOf(composer.label)).toBe("↳ your thread · greet.ts:8-10")
    expect(textOf(composer.quote!)).toBe("> you: body of t1")
    expect([composer.label[1], composer.quote![1]]).toEqual([
      { text: "your", fg: theme.green },
      { text: "you", fg: theme.green },
    ])
    const unsigned = { ...thread[0]!, author: undefined }
    expect(textOf(replying({ replyTarget: { root: unsigned, last: unsigned } }).composer!.label)).toBe("↳ your thread · greet.ts:8-10")
  })

  test("the thread is what is marked, every comment of it, with the caret once on its first", () => {
    const answered = byKey(replying(), "t1")
    expect(answered.row).toBeNull()
    expect(answered.comments.map((c) => [c.highlighted, c.caret, c.dim])).toEqual([
      [true, "▸ ", false],
      [true, "  ", false],
    ])
  })

  test("every other thread is dimmed, and none is highlighted", () => {
    const m = replying()
    expect(byKey(m, "u1").comments.map((c) => [c.highlighted, c.caret, c.dim])).toEqual([[false, "  ", true]])
    expect(byKey(m, SHELF).row).toMatchObject({ dim: true, highlighted: false })
  })

  test("a thread answered while folded keeps its one row, marked", () => {
    const folded = replying({ expandedThreadIds: new Set(["t1"]), highlightedIndex: 0 })
    expect(byKey(folded, "t1").row).toMatchObject({ highlighted: true, caret: "▸ ", dim: false })
  })

  test("a new comment is in no thread: none is dimmed, and the highlight stays where it was", () => {
    const m = replying({ replyTarget: null })
    expect(m.composer!.quote).toBeNull()
    expect(m.header.right).toBe("Composing")
    expect(m.threads.flatMap((t) => t.comments.map((c) => [c.key, c.dim, c.highlighted]))).toEqual([
      ["t1", false, false],
      ["t2", false, true],
      ["u1", false, false],
    ])
    const reading = replying({ mode: "view", replyTarget: null })
    expect(m.threads).toEqual(reading.threads)
  })

  test("an edit keeps its comment highlighted in its thread, and dims the others", () => {
    const m = replying({ mode: "edit", replyTarget: null, editingId: "t2" })
    expect(byKey(m, "t1").comments.map((c) => [c.key, c.highlighted, said(c.notes), c.dim])).toEqual([
      ["t1", false, "", false],
      ["t2", true, "editing", false],
    ])
    expect(byKey(m, "u1").comments[0]!.dim).toBe(true)
    expect(m.composer!.quote).toBeNull()
  })

  test("nothing is dimmed while reading: the shelf is only muted", () => {
    const m = replying({ mode: "view", replyTarget: null })
    expect(m.threads.flatMap((t) => t.comments.map((c) => c.dim))).toEqual([false, false, false])
    expect(byKey(m, SHELF).row).toMatchObject({ dim: false, muted: true })
  })

  test("writing moves nothing: every item keeps its rows and the blank rows over it, whatever is written and wherever the highlight is", () => {
    const shape = (m: ReturnType<typeof model>) => m.threads.map((t) => [t.key, t.file?.gap ?? null, gapOf(t), t.comments.length])
    const reading = shape(replying({ mode: "view", replyTarget: null, scopeFilename: null }))
    for (const highlightedIndex of [0, 1, 2, 3]) {
      expect(shape(replying({ mode: "view", replyTarget: null, scopeFilename: null, highlightedIndex }))).toEqual(reading)
      expect(shape(replying({ scopeFilename: null, highlightedIndex }))).toEqual(reading)
      expect(shape(replying({ replyTarget: null, scopeFilename: null, highlightedIndex }))).toEqual(reading)
      expect(shape(replying({ mode: "edit", replyTarget: null, editingId: "t2", scopeFilename: null, highlightedIndex }))).toEqual(reading)
    }
    expect(replying({ scopeFilename: null }).threadSizes).toEqual(replying({ mode: "view", replyTarget: null, scopeFilename: null }).threadSizes)
  })
})

const fitted48 = () => model({ focused: true, comments: many(1) }).hints!

describe("the thread panel's hints", () => {
  const hunk = "@@ -1,1 +1,1 @@\n-a\n+b"
  // Wide enough for every hint; what a narrow panel keeps is its own test.
  const WIDE = 200
  const hints = (input: Partial<ThreadPanelInput>) => model({ focused: true, width: WIDE, ...input }).hints!
  const hintKeys = (input: Partial<ThreadPanelInput>) => hints(input).map(([key]) => key)

  test("are absent while composing", () => {
    expect(model({ mode: "compose" }).hints).toBeNull()
    expect(model({ mode: "edit" }).hints).toBeNull()
  })

  test("offer focus and close while unfocused", () => {
    expect(model({ comments: many(1) }).hints).toEqual([["Ctrl-l", "focus"], ["Ctrl-t", "close"]])
  })

  test("offer new or draft, and the way out, on an empty panel", () => {
    expect(hints({})).toEqual([["n", "new"], ["Ctrl-h", "diff"], ["Ctrl-e", "expand"], ["q", "close"], ["g?", "more"]])
    expect(hints({ draft: "wip" })[0]).toEqual(["n", "draft"])
  })

  test("keep only the hints that fit the panel whole, in their order, and always end with where the rest are", () => {
    const fitted = (width: number) => model({ focused: true, comments: many(1), width }).hints!
    // 48 columns leave the row 44: four hints and the last one.
    expect(fitted(48)).toEqual([["n", "new"], ["j/k", "nav"], ["za", "fold"], ["r", "reply"], ["g?", "more"]])
    expect(fitted(48 + 8).map(([key]) => key)).toEqual(["n", "j/k", "za", "r", "e", "g?"])
    expect(fitted(12)).toEqual([["g?", "more"]])
    for (const width of [20, 48, 64, 90, 140]) {
      const row = fitted(width).map(([key, label]) => `${key} ${label}`).join("  ")
      expect(row.length).toBeLessThanOrEqual(width - 4)
      expect(row.endsWith("g? more")).toBe(true)
    }
  })

  test("are a fresh list each time, so a store that reconciles into one never writes into the next", () => {
    const first = fitted48()
    const second = fitted48()
    expect(first.at(-1)).toEqual(second.at(-1)!)
    expect(first.at(-1)).not.toBe(second.at(-1))
  })

  test("offer only to open or close a shelf, and the ways on, while the highlight is on its row", () => {
    const resolved = [comment("a1", 1, { isThreadResolved: true })]
    expect(hints({ comments: resolved })).toEqual([
      ["n", "new"],
      ["j/k", "nav"],
      ["za", "open"],
      ["Ctrl-h", "diff"],
      ["Ctrl-e", "expand"],
      ["q", "close"],
      ["g?", "more"],
    ])
    expect(hintKeys({ comments: resolved, openShelves: SHELF_OPEN })).toEqual(["n", "j/k", "za", "Ctrl-h", "Ctrl-e", "q", "g?"])
    expect(hints({ comments: resolved, openShelves: SHELF_OPEN })[2]).toEqual(["za", "close"])
  })

  test("offer code, image and submit only when the highlighted comment allows them", () => {
    const base = ["n", "j/k", "za", "r", "e", "d", "x", "o", "Ctrl-h", "Ctrl-e", "q", "g?"]
    expect(hintKeys({ comments: many(1) })).toEqual(base)
    expect(hintKeys({ comments: [comment("a1", 1, { diffHunk: hunk })] })).toContain("c")
    expect(hintKeys({ comments: [comment("a1", 1, { body: "![x](https://example.com/x.png)" })] })).toContain("O")
    expect(hintKeys({ comments: [comment("a1", 1, { status: "local" })], appMode: "pr" })).toContain("S")
    expect(hintKeys({ comments: [comment("a1", 1, { localEdit: "b" })], appMode: "pr" })).toContain("S")
    expect(hintKeys({ comments: [comment("a1", 1, { status: "local" })], appMode: "local" })).not.toContain("S")
    expect(hintKeys({ comments: many(1), appMode: "pr" })).not.toContain("S")
  })
})

describe("the thread panel's pickers", () => {
  const compose = { mode: "compose" as const }
  const mentionRows = (names: string[], selected: number) => ({
    kind: "rows" as const,
    title: "@mention",
    accent: theme.blue,
    rows: names.map((text) => ({ text })),
    selected,
  })

  test("only while composing, the emoji session winning over a mention one", () => {
    const mentionPicker = { query: "", selectedIndex: 0, atOffset: 0 }
    expect(model({ mentionPicker }).picker).toBeNull()
    expect(model({ ...compose }).picker).toBeNull()
    expect(
      model({ ...compose, mentionPicker, emojiPicker: { query: "zzzq", selectedIndex: 0, colonOffset: 0 } }).picker
    ).toEqual({ kind: "emoji-empty", text: "No emoji for :zzzq" })
  })

  test("list the emoji found, the selection clamped to them", () => {
    const picker = model({ ...compose, emojiPicker: { query: "tada", selectedIndex: 9, colonOffset: 0 } }).picker
    expect(picker).toMatchObject({ kind: "emoji", selected: 0 })
    expect(picker?.kind === "emoji" && picker.rows[0]!.name).toBe("tada")
  })

  test("list the symbols a code span matches, the selection clamped to them", () => {
    const picker = model({
      ...compose,
      symbolPicker: { query: "fan", selectedIndex: 4, backtickOffset: 0 },
      symbolCandidates: ["other", "FancyViewController"],
    }).picker
    expect(picker).toMatchObject({ kind: "symbol", picker: { kind: "rows", title: "`symbol", selected: 0 } })
    expect(picker?.kind === "symbol" && picker.picker.kind === "rows" && picker.picker.rows.map((row) => row.text)).toEqual([
      "FancyViewController",
    ])
  })

  test("draw no picker for a code span that matches nothing", () => {
    const symbolPicker = { query: "zzzq", selectedIndex: 0, backtickOffset: 0 }
    expect(model({ ...compose, symbolPicker, symbolCandidates: ["other"] }).picker).toBeNull()
  })

  test("list the names a mention matches, the selection clamped to them", () => {
    const picker = model({
      ...compose,
      mentionPicker: { query: "bo", selectedIndex: 3, atOffset: 0 },
      mentionCandidates: ["alice", "bob"],
    }).picker
    expect(picker).toMatchObject({ kind: "mention", picker: mentionRows(["@bob"], 0) })
  })

  test("draw a mention row as its author is drawn, a local @you unprefixed", () => {
    const picker = model({
      ...compose,
      mentionPicker: { query: "", selectedIndex: 0, atOffset: 0 },
      mentionCandidates: ["@you", "alice"],
    }).picker
    expect(picker).toMatchObject({ kind: "mention", picker: mentionRows(["@you", "@alice"], 0) })
  })

  test("say why a mention finds nobody", () => {
    const empty = (query: string, mentionSearchQuery: string | null) =>
      model({ ...compose, mentionPicker: { query, selectedIndex: 0, atOffset: 0 }, mentionSearchQuery }).picker
    expect(empty("", null)).toEqual({ kind: "mention", picker: { kind: "empty", text: "No participants to mention" } })
    expect(empty("zed", "zed")).toEqual({ kind: "mention", picker: { kind: "empty", text: "Searching GitHub for @zed…" } })
    expect(empty("zed", "ze")).toEqual({ kind: "mention", picker: { kind: "empty", text: "No match for @zed" } })
    expect(emptyPickerMessage("zed", null)).toBe("No match for @zed")
  })
})

describe("the thread panel's text", () => {
  test("times a comment in minutes, hours, days and weeks, then by date", () => {
    expect(formatTimeAgo(ago(30_000), NOW)).toBe("now")
    expect(formatTimeAgo(ago(5 * MINUTE), NOW)).toBe("5m")
    expect(formatTimeAgo(ago(59 * MINUTE), NOW)).toBe("59m")
    expect(formatTimeAgo(ago(3 * HOUR), NOW)).toBe("3h")
    expect(formatTimeAgo(ago(6 * DAY), NOW)).toBe("6d")
    expect(formatTimeAgo(ago(15 * DAY), NOW)).toBe("2w")
    const old = ago(45 * DAY)
    expect(formatTimeAgo(old, NOW)).toBe(new Date(old).toLocaleDateString([], { month: "short", day: "numeric" }))
  })

  test("prefixes a GitHub login with @, but not the local @you", () => {
    expect(displayAuthor("alice")).toBe("@alice")
    expect(displayAuthor("@you")).toBe("@you")
  })

  test("leads a row with its flash label, else the caret", () => {
    expect(caretContent("a", false)).toBe("a ")
    expect(caretContent(undefined, true)).toBe("▸ ")
    expect(caretContent(undefined, false)).toBe("  ")
  })
})

describe("the @mention picker's highlighted matches (spec 007)", () => {
  const rowsFor = (query: string, mentionCandidates: string[]) => {
    const picker = model({ mode: "compose", mentionPicker: { query, selectedIndex: 0, atOffset: 0 }, mentionCandidates }).picker
    return picker?.kind === "mention" && picker.picker.kind === "rows" ? picker.picker.rows : []
  }

  test("the login's matched characters land past the @ the row adds", () => {
    expect(rowsFor("al", ["alice", "bob"])).toEqual([
      {
        text: "@alice",
        spans: [
          { text: "@", matched: false },
          { text: "al", matched: true },
          { text: "ice", matched: false },
        ],
      },
    ])
  })

  test("a local @you, stored with its @, lands on the same characters", () => {
    expect(rowsFor("you", ["@you", "alice"])[0]!.spans).toEqual([
      { text: "@", matched: false },
      { text: "you", matched: true },
    ])
  })

  test("no query draws every login plain", () => {
    expect(rowsFor("", ["alice"])[0]!.spans).toEqual([{ text: "@alice", matched: false }])
  })
})

describe("the PR's conversation in the panel", () => {
  const prComment = comment("conversation-1", 0, { filename: "", conversation: { kind: "comment", githubId: 1 } })
  const review = comment("review-R", 0, {
    filename: "",
    conversation: { kind: "review", reviewId: 2, state: "APPROVED" },
    body: "ship it ![shot](https://github.com/user-attachments/assets/x.png)",
  })
  const unscoped = (input: Partial<ThreadPanelInput>) => model({ scopeFilename: null, ...input })

  test("each entry is a comment under a header of its own, on no line", () => {
    const threads = unscoped({ comments: [prComment, review, comment("c", 3)] }).threads
    // An entry is on no line, so its gutter is blank, as wide as the code threads' so its author lines up; a review says its verdict beside its author.
    expect(threads.map((t) => [t.comments[0]!.gutter, said(t.comments[0]!.notes)])).toEqual([
      ["    ", ""],
      ["    ", "review · approved"],
      [":3  ", ""],
    ])
    expect(threads.map((t) => t.file?.name ?? null)).toEqual(["PR conversation", null, "greet.ts"])
    expect(textOf(threads[0]!.file!.counts)).toBe("2")
  })

  test("a review's verdict has its colour: approval green, a request for changes red, the rest quiet", () => {
    const verdict = (state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED") => {
      const entry = comment("review-R", 0, { filename: "", conversation: { kind: "review", reviewId: 2, state } })
      return unscoped({ comments: [entry] }).threads[0]!.comments[0]!.notes.at(-1)
    }
    expect(verdict("APPROVED")).toEqual({ text: "review · approved", fg: theme.green })
    expect(verdict("CHANGES_REQUESTED")).toEqual({ text: "review · changes requested", fg: theme.red })
    expect(verdict("COMMENTED")).toEqual({ text: "review · commented", fg: theme.overlay1 })
    expect(verdict("DISMISSED")).toEqual({ text: "review · dismissed", fg: theme.overlay1 })
  })

  test("the composer says it writes to the conversation", () => {
    expect(unscoped({ comments: [prComment], mode: "compose", conversation: true }).composer!.label[0]!.text).toBe("Reply to the conversation")
    expect(unscoped({ comments: [prComment], mode: "edit", conversation: true }).composer!.label[0]!.text).toBe("Editing PR comment")
  })

  test("its hints leave out what needs code, a thread or a local comment", () => {
    const hintKeys = (comments: Comment[]) => unscoped({ comments, focused: true, width: 200 }).hints!.map(([key]) => key)
    expect(hintKeys([prComment])).toEqual(["j/k", "Enter", "r", "+", "Ctrl-h", "Ctrl-e", "q", "g?"])
    expect(hintKeys([review])).toContain("O")
  })
})
