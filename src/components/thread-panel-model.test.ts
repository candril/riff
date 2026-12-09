import { describe, expect, test } from "bun:test"
import {
  caretContent,
  displayAuthor,
  formatTimeAgo,
  getStatusColor,
  threadPanelModel,
  visibleOverlayCommentIds,
  type ThreadPanelInput,
} from "./thread-panel-model"
import { emptyPickerMessage } from "./thread-panel-picker"
import { threadTextWidth } from "./thread-rows-estimate"
import { colors, theme } from "../theme"
import type { Comment } from "../types"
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
      thread.header.folded ? [thread.key] : thread.comments.map((c) => c.key)
    )
    expect(drawn).toContain(SHELF)
    expect(drawn).toContain("t0")
    expect(byKey(m, "t33").comments).toHaveLength(2)
    expect(
      visibleOverlayCommentIds(comments, { toggledThreadIds: expandedThreadIds, openShelves: SHELF_OPEN }, 50, false, { textWidth: threadTextWidth(48), viewportRows: 0, grouped: false })
    ).toEqual(drawn)
  })
})

describe("the thread panel's threads", () => {
  const replies = [comment("r1", 3), comment("r2", 3, { inReplyTo: "r1", author: "bob" })]
  const resolved = replies.map((c) => ({ ...c, isThreadResolved: c.id === "r1" }))

  test("an expanded thread lists every comment, root flush and replies indented", () => {
    const m = model({ comments: replies })
    const [thread] = m.threads
    expect(thread!.header).toMatchObject({ folded: false, caret: null, preview: null, age: "5m" })
    expect(thread!.comments.map((c) => [c.key, c.indent, c.bodyIndent])).toEqual([
      ["r1", 0, 4],
      ["r2", 2, 4],
    ])
    expect(m.threadSizes).toEqual([3])
  })

  test("a folded thread is its one row alone", () => {
    const m = model({ comments: [comment("x1", 1), ...resolved], openShelves: SHELF_OPEN })
    expect(m.threads.map((thread) => thread.key)).toEqual(["x1", SHELF, "r1"])
    expect(m.threads.map((thread) => thread.comments.length)).toEqual([1, 0, 0])
    expect(m.threadSizes).toEqual([2, 1, 1])
    expect(byKey(m, "r1").header).toMatchObject({ folded: true, shelf: null, author: "@alice", preview: "body of r1", age: null })
  })

  test("expandedThreadIds flips a thread's default fold", () => {
    const unfolded = model({ comments: resolved, expandedThreadIds: new Set(["r1"]), openShelves: SHELF_OPEN })
    expect(unfolded.threadSizes).toEqual([1, 3])
    expect(model({ comments: replies, expandedThreadIds: new Set(["r1"]) }).threadSizes).toEqual([1])
  })

  test("a file's resolved threads are behind one row, its shelf, until that is opened", () => {
    const comments = [comment("x1", 9), ...resolved, comment("s1", 4, { isThreadResolved: true })]
    const closed = model({ comments })
    expect(closed.threads.map((thread) => thread.key)).toEqual(["x1", SHELF])
    expect(closed.threads[1]!.header).toMatchObject({
      folded: true,
      shelf: "✓ 2 resolved",
      caret: "▸ ",
      caretFg: theme.overlay0,
      highlighted: false,
      gap: 1,
    })
    expect(closed.threadSizes).toEqual([2, 1])

    const opened = model({ comments, openShelves: SHELF_OPEN, highlightedIndex: 1 })
    expect(opened.threads.map((thread) => thread.key)).toEqual(["x1", SHELF, "r1", "s1"])
    expect(opened.threads[1]!.header).toMatchObject({ caret: "▾ ", caretFg: theme.blue, highlighted: true })
    // The threads it lists sit straight under it.
    expect(opened.threads.map((thread) => thread.header.gap)).toEqual([0, 1, 0, 0])
  })

  test("a shelf says when something unseen is on it", () => {
    expect(model({ comments: resolved, unseenIds: new Set(["r2"]) }).threads[0]!.header.unseen).toBe(true)
    expect(model({ comments: resolved }).threads[0]!.header.unseen).toBe(false)
  })

  test("says where it is: the file and line when scoped to a file, the line alone under a file header", () => {
    expect(model({ comments: replies }).threads[0]).toMatchObject({ file: null, header: { label: "greet.ts", line: ":3" } })
    expect(model({ comments: replies, scopeFilename: null }).threads[0]).toMatchObject({
      file: { gap: 0, dir: "src/", name: "greet.ts", counts: "1 open" },
      header: { label: null, line: ":3" },
    })
  })

  test("says a range by both its ends", () => {
    expect(model({ comments: [comment("m1", 14, { startLine: 10 })] }).threads[0]!.header.line).toBe(":10-14")
    expect(model({ comments: [comment("m1", 14, { startLine: 14 })] }).threads[0]!.header.line).toBe(":14")
  })

  test("signs its state: resolved, outdated, not yet on GitHub, or open", () => {
    const glyph = (fields: Partial<Comment>) =>
      byKey(model({ comments: [comment("g1", 1, fields)], openShelves: SHELF_OPEN }), "g1").header.glyph
    expect(glyph({})).toEqual({ text: "●", fg: colors.commentMarker })
    expect(glyph({ isThreadResolved: true })).toEqual({ text: "✓", fg: theme.green })
    expect(glyph({ outdated: true })).toEqual({ text: "⊘", fg: theme.peach })
    expect(glyph({ isThreadResolved: true, outdated: true })).toEqual({ text: "✓", fg: theme.green })
    expect(glyph({ status: "local" })).toEqual({ text: "◌", fg: colors.commentLocal })
    expect(glyph({ status: "pending" })).toEqual({ text: "◌", fg: colors.commentPending })
  })

  test("counts the replies, and ages by the last thing written", () => {
    const aged = [comment("r1", 3, { createdAt: ago(3 * DAY) }), comment("r2", 3, { inReplyTo: "r1", createdAt: ago(2 * HOUR) })]
    expect(model({ comments: aged }).threads[0]!.header).toMatchObject({ replies: "+1", age: "2h" })
    expect(model({ comments: aged.slice(0, 1) }).threads[0]!.header).toMatchObject({ replies: null, age: "3d" })
  })

  test("only a resolved thread is dim, and only while folded", () => {
    const dim = (comments: Comment[], expanded: string[] = []) =>
      byKey(model({ comments, expandedThreadIds: new Set(expanded), openShelves: SHELF_OPEN }), "r1").header.dim
    expect(dim(resolved)).toBe(true)
    expect(dim(resolved, ["r1"])).toBe(false)
    expect(dim(replies, ["r1"])).toBe(false)
  })

  test("a folded thread previews the first line that says anything, cut to the row", () => {
    const preview = (body: string, width = 80) =>
      model({ comments: [comment("p1", 1, { body })], expandedThreadIds: new Set(["p1"]), width }).threads[0]!.header.preview
    expect(preview("\n\n  nit: trailing space\nmore")).toBe("nit: trailing space")
    expect(preview("![shot](https://example.com/s.png)\nsee above")).toBe("see above")
    const cut = preview("a remark that runs well past what a narrow panel has room for", 48)!
    expect(cut.endsWith("…")).toBe(true)
    // The stack's 42 columns, less the caret, `● greet.ts:1`, the author and the spaces between.
    expect(Bun.stringWidth(cut)).toBeLessThanOrEqual(42 - 2 - 12 - 2 - 6 - 2)
  })

  test("flags a thread with something unseen in it", () => {
    expect(model({ comments: replies, unseenIds: new Set(["r2"]) }).threads[0]!.header.unseen).toBe(true)
    expect(model({ comments: replies }).threads[0]!.header.unseen).toBe(false)
  })

  test("parts threads by a blank row, but not two folded ones", () => {
    const comments = [comment("a1", 1), comment("b1", 2), comment("c1", 3), comment("d1", 4)]
    const m = model({ comments, expandedThreadIds: new Set(["b1", "c1"]) })
    expect(m.threads.map((thread) => thread.header.gap)).toEqual([0, 1, 0, 1])
  })

  test("heads each file's threads once when unscoped, a blank row above every header but the first", () => {
    const comments = [
      comment("a1", 1),
      comment("a2", 9, { isThreadResolved: true }),
      comment("b1", 2, { filename: "src/util/format.ts" }),
    ]
    const m = model({ comments, scopeFilename: null })
    expect(m.threads.map((thread) => thread.file)).toEqual([
      { gap: 0, dir: "src/", name: "greet.ts", counts: "1 open · 1 ✓" },
      null,
      { gap: 1, dir: "src/util/", name: "format.ts", counts: "1 open" },
    ])
    // A thread sits straight under its file's header, and so does the shelf of a file with nothing open.
    expect(m.threads.map((thread) => thread.header.gap)).toEqual([0, 1, 0])
    expect(m.threadSizes).toEqual([3, 1, 3])
    const settled = model({ comments: comments.slice(1, 2), scopeFilename: null }).threads[0]!
    expect(settled).toMatchObject({ key: SHELF, file: { counts: "1 ✓" }, header: { gap: 0 } })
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

  test("a highlighted folded thread carries the caret", () => {
    const header = byKey(model({ comments: resolved, openShelves: SHELF_OPEN, highlightedIndex: 1 }), "r1").header
    expect(header).toMatchObject({ caret: "▸ ", caretFg: theme.blue, highlighted: true })
    const other = byKey(model({ comments: resolved, openShelves: SHELF_OPEN }), "r1").header
    expect(other).toMatchObject({ caret: "  ", caretFg: theme.overlay0, highlighted: false })
  })

  test("a flash label takes the caret's place on a comment, on a folded thread and on a shelf", () => {
    const flashLabels = new Map([["r1", "f"], ["z1", "gh"], [SHELF, "j"]])
    const comments = [...replies, comment("z1", 9, { isThreadResolved: true })]
    const m = model({ comments, flashLabels, openShelves: SHELF_OPEN })
    expect(m.threads[0]!.comments[0]).toMatchObject({ caret: "f ", caretFg: colors.flashLabel, highlighted: true })
    expect(m.threads[0]!.comments[1]).toMatchObject({ caret: "  ", caretFg: theme.overlay0 })
    expect(byKey(m, SHELF).header).toMatchObject({ caret: "j ", caretFg: colors.flashLabel })
    expect(byKey(m, "z1").header).toMatchObject({ caret: "gh", caretFg: colors.flashLabel })
  })

  test("a comment row says its status only while GitHub does not have it", () => {
    const status = (fields: Partial<Comment>) => model({ comments: [comment("a1", 1, fields)] }).threads[0]!.comments[0]!.status
    expect(status({ status: "synced" })).toBeNull()
    expect(status({ status: "local" })).toBe("local")
    expect(status({ status: "pending" })).toBe("pending")
  })

  test("a comment row says who, when, its status and whether it is edited or being edited", () => {
    const comments = [comment("a1", 1, { status: "local", localEdit: "new body", author: "@you", createdAt: ago(2 * HOUR) })]
    const [row] = model({ comments, editingId: "a1" }).threads[0]!.comments
    expect(row).toMatchObject({
      author: "@you",
      time: "2h",
      status: "local",
      statusFg: colors.commentLocal,
      edited: true,
      editing: true,
      bodyText: "new body",
      reactions: null,
    })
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
  const label = (input: Partial<ThreadPanelInput>) => model({ comments: onLine3, mode: "compose", ...input }).composer?.label

  test("is absent outside compose and edit", () => {
    expect(model().composer).toBeNull()
  })

  test("labels what is written and where", () => {
    expect(model({ mode: "edit" }).composer).toEqual({ mode: "edit", label: "Editing comment", quote: null })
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
    expect(replying().composer).toEqual({
      mode: "compose",
      label: "↳ alice's thread · greet.ts:8-10",
      quote: "> @bob: Done in the next push.",
    })
    expect(replying().header.right).toBe("Replying")
  })

  test("a thread written here is the reader's own", () => {
    const mine = { ...thread[0]!, author: "@you" }
    expect(replying({ replyTarget: { root: mine, last: mine } }).composer).toMatchObject({
      label: "↳ your thread · greet.ts:8-10",
      quote: "> @you: body of t1",
    })
    const unsigned = { ...thread[0]!, author: undefined }
    expect(replying({ replyTarget: { root: unsigned, last: unsigned } }).composer!.label).toBe("↳ your thread · greet.ts:8-10")
  })

  test("the thread is what is marked, on its first row, and none of its comments", () => {
    const answered = byKey(replying(), "t1")
    expect(answered.header).toMatchObject({
      folded: false,
      highlighted: true,
      caret: "▸ ",
      caretFg: theme.blue,
      replying: true,
      age: null,
      dim: false,
    })
    expect(answered.comments.map((c) => [c.highlighted, c.caret, c.dim])).toEqual([
      [false, "  ", false],
      [false, "  ", false],
    ])
  })

  test("every other thread is dimmed, and none is highlighted", () => {
    const m = replying()
    expect(byKey(m, "u1").header).toMatchObject({ dim: true, highlighted: false, replying: false, age: "5m" })
    expect(byKey(m, "u1").comments.map((c) => [c.highlighted, c.dim])).toEqual([[false, true]])
    expect(byKey(m, SHELF).header).toMatchObject({ dim: true, highlighted: false })
  })

  test("a thread answered while folded keeps its one row, marked", () => {
    const folded = replying({ expandedThreadIds: new Set(["t1"]), highlightedIndex: 0 })
    expect(byKey(folded, "t1").header).toMatchObject({ folded: true, highlighted: true, replying: true, dim: false })
  })

  test("a new comment is in no thread: all of them are dimmed and nothing is highlighted", () => {
    const m = replying({ replyTarget: null })
    expect(m.composer!.quote).toBeNull()
    expect(m.header.right).toBe("Composing")
    expect(m.threads.map((t) => [t.header.dim, t.header.highlighted, t.header.replying])).toEqual([
      [true, false, false],
      [true, false, false],
      [true, false, false],
    ])
  })

  test("an edit keeps its comment highlighted in its thread, and dims the others", () => {
    const m = replying({ mode: "edit", replyTarget: null, editingId: "t2" })
    expect(byKey(m, "t1").header).toMatchObject({ dim: false, highlighted: false, replying: false, age: "5m" })
    expect(byKey(m, "t1").comments.map((c) => [c.key, c.highlighted, c.editing, c.dim])).toEqual([
      ["t1", false, false, false],
      ["t2", true, true, false],
    ])
    expect(byKey(m, "u1").header.dim).toBe(true)
    expect(m.composer!.quote).toBeNull()
  })

  test("nothing is dimmed while reading", () => {
    const m = replying({ mode: "view", replyTarget: null })
    expect(m.threads.map((t) => t.header.dim)).toEqual([false, false, true])
    expect(byKey(m, "t1").comments.map((c) => c.dim)).toEqual([false, false])
  })
})

describe("the code a thread is on", () => {
  const hunk = "@@ -8,2 +8,3 @@\n context\n-\told()\n+\tfresh()"
  const coded = [comment("c1", 9, { diffHunk: hunk }), comment("c2", 9, { inReplyTo: "c1" })]
  const plain = comment("p1", 20)

  test("is drawn for the thread the highlight is in, whichever of its comments that is on", () => {
    for (const highlightedIndex of [0, 1]) {
      const m = model({ comments: [...coded, plain], highlightedIndex })
      expect(byKey(m, "c1").code).toEqual({ numberWidth: 1, lines: [{ number: "9", sign: "+", text: "  fresh()" }] })
      expect(byKey(m, "c1").header.lit).toBe(true)
      expect(byKey(m, "p1")).toMatchObject({ code: null, header: { lit: false } })
    }
    expect(model({ comments: [...coded, plain], highlightedIndex: 0 }).threadSizes).toEqual([4, 2])
  })

  test("is not drawn for any other thread, and a thread without stored code only has its line lit", () => {
    const m = model({ comments: [...coded, plain], highlightedIndex: 2 })
    expect(byKey(m, "c1")).toMatchObject({ code: null, header: { lit: false } })
    expect(byKey(m, "p1")).toMatchObject({ code: null, header: { lit: true } })
  })

  test("leaves an unnumbered row its cell, the numbers aligned to the widest", () => {
    const range = comment("r1", 100, { startLine: 99, diffHunk: "@@ -99,2 +99,2 @@\n first\n-old\n+new" })
    expect(model({ comments: [range] }).threads[0]!.code).toEqual({
      numberWidth: 3,
      lines: [
        { number: "99", sign: " ", text: "first" },
        { number: "", sign: "-", text: "old" },
        { number: "100", sign: "+", text: "new" },
      ],
    })
  })

  test("is drawn under a folded thread the highlight is on", () => {
    const m = model({ comments: coded, expandedThreadIds: new Set(["c1"]) })
    expect(m.threads[0]).toMatchObject({ header: { folded: true, lit: true }, code: { lines: [{ number: "9" }] } })
    expect(m.threadSizes).toEqual([2])
  })

  test("follows what is written: the answered thread while replying, none for a new comment", () => {
    const replying = model({ comments: [...coded, plain], mode: "compose", replyTarget: { root: coded[0]!, last: coded[1]! }, highlightedIndex: 2 })
    expect(byKey(replying, "c1")).toMatchObject({ code: { numberWidth: 1 }, header: { lit: true } })
    expect(byKey(replying, "p1").header.lit).toBe(false)

    const composing = model({ comments: [...coded, plain], mode: "compose" })
    expect(composing.threads.map((thread) => [thread.code, thread.header.lit])).toEqual([[null, false], [null, false]])
  })

  test("is none on a shelf's row or a conversation entry", () => {
    const resolved = comment("s1", 3, { isThreadResolved: true, diffHunk: hunk })
    expect(model({ comments: [resolved] }).threads[0]).toMatchObject({ key: SHELF, code: null, header: { lit: false } })
    const entry = comment("conversation-1", 0, { filename: "", conversation: { kind: "comment", githubId: 1 }, diffHunk: hunk })
    expect(model({ comments: [entry], scopeFilename: null }).threads[0]!.code).toBeNull()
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

  test("colours each status", () => {
    expect(getStatusColor("local")).toBe(colors.commentLocal)
    expect(getStatusColor("pending")).toBe(colors.commentPending)
    expect(getStatusColor("synced")).toBe(colors.commentSynced)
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

  test("each entry says what it is, not a file and line, under a header of its own", () => {
    const threads = unscoped({ comments: [prComment, review, comment("c", 3)] }).threads
    expect(threads.map((t) => [t.header.label, t.header.line, t.header.glyph?.text ?? null])).toEqual([
      ["PR comment", null, null],
      ["review · approved", null, null],
      [null, ":3", "●"],
    ])
    expect(threads.map((t) => t.file?.name ?? null)).toEqual(["PR conversation", null, "greet.ts"])
    expect(threads[0]!.file!.counts).toBe("2")
  })

  test("the composer says it writes to the conversation", () => {
    expect(unscoped({ comments: [prComment], mode: "compose", conversation: true }).composer?.label).toBe("Reply to the conversation")
    expect(unscoped({ comments: [prComment], mode: "edit", conversation: true }).composer?.label).toBe("Editing PR comment")
  })

  test("its hints leave out what needs code, a thread or a local comment", () => {
    const hintKeys = (comments: Comment[]) => unscoped({ comments, focused: true, width: 200 }).hints!.map(([key]) => key)
    expect(hintKeys([prComment])).toEqual(["j/k", "Enter", "r", "+", "Ctrl-h", "Ctrl-e", "q", "g?"])
    expect(hintKeys([review])).toContain("O")
  })
})
