import { afterEach, describe, expect, test } from "bun:test"
import type { CliRenderer } from "@opentui/core"
import { createThreadPanelIsland } from "../app/thread-panel"
import { mountRenderable } from "../testing/frame"
import type { Comment } from "../types"
import { panelItems } from "../utils/threads"
import { estimatedItemRows } from "./thread-panel-window"
import type { ThreadPanelInput } from "./thread-panel-model"
import { estimatedCommentRows, threadTextWidth } from "./thread-rows-estimate"

const WIDTH = 60
const HEIGHT = 60

let mounted: Awaited<ReturnType<typeof mountRenderable>> | null = null
afterEach(async () => {
  await mounted?.dispose()
  mounted = null
})

function comment(id: string, filename: string, line: number, fields: Partial<Comment> = {}): Comment {
  return { id, filename, line, side: "RIGHT", body: `body of ${id}`, createdAt: "2026-01-10T10:00:00Z", status: "synced", author: "alice", ...fields }
}

const COMMENTS = [
  comment("a1", "src/a.ts", 1, { body: "one\ntwo" }),
  comment("a2", "src/a.ts", 1, { inReplyTo: "a1", body: "three\n\nfour" }),
  comment("b1", "src/a.ts", 4, { isThreadResolved: true }),
  comment("c1", "src/a.ts", 6, { isThreadResolved: true }),
  comment("d1", "src/a.ts", 9, { startLine: 8, diffHunk: "@@ -7,2 +7,3 @@\n context\n+one\n+two" }),
  comment("e1", "src/b.ts", 2, { isThreadResolved: true }),
  comment("f1", "src/b.ts", 3, { body: "a line\n\nand another" }),
]

async function drawn(input: Partial<ThreadPanelInput>) {
  let island: ReturnType<typeof createThreadPanelIsland> | undefined
  mounted = await mountRenderable(
    (renderer) => {
      island = createThreadPanelIsland(renderer as unknown as CliRenderer)
      island.update({
        comments: COMMENTS,
        scopeFilename: null,
        composeFilename: "src/a.ts",
        line: 1,
        replyTarget: null,
        note: false,
        mode: "view",
        appMode: "local",
        highlightedIndex: 0,
        editingId: null,
        draft: "",
        focused: false,
        expanded: false,
        width: WIDTH,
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
        now: Date.parse("2026-01-11T10:00:00Z"),
        ...input,
      })
      return island.host
    },
    { width: WIDTH, height: HEIGHT }
  )
  const rows = (await mounted.frame()).split("\n")
  // Between the panel's header and its key hints.
  const stack = rows.slice(1, rows.length - 1)
  const first = stack.findIndex((row) => row.trim() !== "")
  const last = stack.findLastIndex((row) => row.trim() !== "")
  return { stackRows: last - first + 1, layout: island!.layout()! }
}

describe("the rows the thread window is chosen by", () => {
  for (const grouped of [true, false]) {
    for (const shelves of [[], ["src/a.ts", "src/b.ts"]]) {
      const title = `${grouped ? "under file headers" : "in one file"}, the shelves ${shelves.length > 0 ? "open" : "closed"}`
      test(`are the rows the stack draws, ${title}`, async () => {
        const comments = grouped ? COMMENTS : COMMENTS.filter((each) => each.filename === "src/a.ts")
        const openShelves = new Set(shelves)
        // The highlight is on `d1`, the one thread with code stored, which is drawn under its anchor.
        const highlightedIndex = 2
        const { stackRows } = await drawn({ comments, scopeFilename: grouped ? null : "src/a.ts", openShelves, highlightedIndex })
        const items = panelItems(comments, { toggledThreadIds: new Set(), openShelves })
        const estimated = estimatedItemRows(items, 1, { textWidth: threadTextWidth(WIDTH), viewportRows: 0, grouped })
        expect(items[1]).toMatchObject({ kind: "thread", thread: { id: "d1" } })
        expect(estimated.reduce((rows, each) => rows + each, 0)).toBe(stackRows)
      })
    }
  }

  test("guess an entry's rows as the panel lays it out, a thread's first comment with the blank row and anchor above it", async () => {
    const comments = COMMENTS.filter((each) => each.filename === "src/a.ts")
    const { layout } = await drawn({ comments, scopeFilename: "src/a.ts" })
    const textWidth = threadTextWidth(WIDTH)
    const top = (id: string) => layout.tops.get(id)!
    const byId = (id: string) => comments.find((each) => each.id === id)!
    // A first comment's guess carries the blank row and the anchor above its top.
    expect(top("d1") - top("a2")).toBe(estimatedCommentRows(byId("a2"), textWidth) + 2)
    expect(top("a2") - top("a1")).toBe(estimatedCommentRows(byId("a1"), textWidth) - 2)
  })
})
