import { describe, expect, test } from "bun:test"
import { visibleOverlayCommentIds, windowThreads } from "./thread-panel-window"
import { threadTextWidth } from "./thread-rows-estimate"
import type { Comment } from "../types"
import { panelStops, shelfId } from "../utils/threads"

const NO_FOLDS = { toggledThreadIds: new Set<string>(), openShelves: new Set<string>() }
const UNKNOWN = { textWidth: 42, viewportRows: 0, grouped: false }

function comment(id: string, line: number, inReplyTo?: string, body = id): Comment {
  return {
    id,
    filename: "parser.ts",
    line,
    side: "RIGHT",
    body,
    createdAt: "2026-01-10T10:00:00Z",
    status: "synced",
    author: "alice",
    inReplyTo,
  }
}

describe("the rows flash can label", () => {
  const thread = [comment("a1", 10), comment("a2", 10, "a1")]

  test("an expanded thread offers every comment in it", () => {
    expect(visibleOverlayCommentIds(thread, NO_FOLDS, 0, false, UNKNOWN)).toEqual(["a1", "a2"])
  })

  test("a folded thread is one row — its root", () => {
    const folded = { ...NO_FOLDS, toggledThreadIds: new Set(["a1"]) }
    expect(visibleOverlayCommentIds(thread, folded, 0, false, UNKNOWN)).toEqual(["a1"])
  })

  test("a file's resolved threads are one row, their shelf, until it is opened", () => {
    const resolved = thread.map((c) => ({ ...c, isThreadResolved: true }))
    const open = comment("o1", 20)

    expect(visibleOverlayCommentIds([...resolved, open], NO_FOLDS, 0, false, UNKNOWN)).toEqual(["o1", shelfId("parser.ts")])
    const opened = { ...NO_FOLDS, openShelves: new Set(["parser.ts"]) }
    expect(visibleOverlayCommentIds([...resolved, open], opened, 0, false, UNKNOWN)).toEqual(["o1", shelfId("parser.ts"), "a1"])
    const unfolded = { ...opened, toggledThreadIds: new Set(["a1"]) }
    expect(visibleOverlayCommentIds([...resolved, open], unfolded, 0, false, UNKNOWN)).toEqual([
      "o1",
      shelfId("parser.ts"),
      "a1",
      "a2",
    ])
  })

  test("only what is on screen: the window follows the highlight", () => {
    const many = Array.from({ length: 40 }, (_, i) => comment(`c${i}`, i + 1))

    const top = visibleOverlayCommentIds(many, NO_FOLDS, 0, false, UNKNOWN)
    expect(top).toEqual(many.slice(0, 24).map((c) => c.id))

    // Standing at the end, the window has moved down with the cursor.
    const bottom = visibleOverlayCommentIds(many, NO_FOLDS, 39, false, UNKNOWN)
    expect(bottom).toContain("c39")
    expect(bottom).not.toContain("c0")
  })
})

describe("the page the window shows", () => {
  const textWidth = threadTextWidth(48)
  // A thread of one comment is three rows with the blank row above it, two at the top of a page.
  const threads = (count: number) => Array.from({ length: count }, (_, i) => comment(`c${i}`, i + 1))
  // One paragraph that wraps to about thirty rows of a root's body column.
  const long = "word ".repeat(Math.ceil((textWidth * 30) / 5))
  const drawn = (comments: Comment[], highlightedIndex: number, viewportRows: number) =>
    panelStops(windowThreads(comments, NO_FOLDS, highlightedIndex, false, { textWidth, viewportRows, grouped: false }).window.items).map(
      (c) => c.id
    )
  const first = (comments: Comment[], highlightedIndex: number, viewportRows: number) => drawn(comments, highlightedIndex, viewportRows)[0]

  test("starts at the first thread wherever the highlight is, while every thread fits the panel", () => {
    for (let highlighted = 0; highlighted < 5; highlighted++) {
      expect(drawn(threads(5), highlighted, 14)).toEqual(["c0", "c1", "c2", "c3", "c4"])
    }
  })

  test("stays put while the highlight moves among the threads that fit, and turns when it steps past the last of them", () => {
    // Eight rows hold three threads: 2 + 3 + 3.
    const comments = threads(8)
    expect([0, 1, 2].map((highlighted) => first(comments, highlighted, 8))).toEqual(["c0", "c0", "c0"])
    expect([3, 4].map((highlighted) => first(comments, highlighted, 8))).toEqual(["c2", "c2"])
    expect([5, 6].map((highlighted) => first(comments, highlighted, 8))).toEqual(["c4", "c4"])
  })

  test("ends the list at the panel's foot: the last page starts as far up as still fits", () => {
    // The page after `c4 c5 c6` would be `c6 c7` over three empty rows.
    expect(drawn(threads(8), 7, 8)).toEqual(["c5", "c6", "c7"])
    // Five threads in a panel that holds four: the last one brings the three before it.
    expect(drawn(threads(5), 4, 11)).toEqual(["c1", "c2", "c3", "c4"])
    expect(drawn(threads(5), 3, 11)).toEqual(["c0", "c1", "c2", "c3", "c4"])
  })

  test("heads a page with the last thread of the one before, so where the reader came from is still in view", () => {
    const comments = threads(8)
    const window = windowThreads(comments, NO_FOLDS, 3, false, { textWidth, viewportRows: 8, grouped: false }).window
    expect(window.before).toBe(2)
    expect(panelStops(window.items).slice(0, 2).map((c) => c.id)).toEqual(["c2", "c3"])
  })

  test("comes back to the same pages going up as going down", () => {
    const comments = threads(8)
    const down = [0, 1, 2, 3, 4, 5, 6, 7].map((highlighted) => first(comments, highlighted, 8))
    const up = [7, 6, 5, 4, 3, 2, 1, 0].map((highlighted) => first(comments, highlighted, 8)).reverse()
    expect(up).toEqual(down)
  })

  test("gives a thread taller than the panel a page of its own", () => {
    const comments = [comment("s1", 1), comment("tall", 2, undefined, long), comment("s2", 3), comment("s3", 4)]
    expect(first(comments, 0, 18)).toBe("s1")
    expect(first(comments, 1, 18)).toBe("tall")
    expect(first(comments, 2, 18)).toBe("s2")
    expect(first(comments, 3, 18)).toBe("s2")
  })

  test("counts a file's header and the blank rows around it toward the page", () => {
    const other = (id: string, line: number): Comment => ({ ...comment(id, line), filename: "zeta.ts" })
    const comments = [comment("a1", 1), comment("a2", 2), other("z1", 1)]
    const firstOf = (grouped: boolean) =>
      panelStops(windowThreads(comments, NO_FOLDS, 2, false, { textWidth, viewportRows: 10, grouped }).window.items)[0]!.id
    // Three threads fit ten rows; a header over each file's threads, and the blank rows around it, take the third off the page.
    expect(firstOf(false)).toBe("a1")
    expect(firstOf(true)).toBe("a2")
  })

  test("holds no more threads than are mounted at once", () => {
    const folded = { ...NO_FOLDS, toggledThreadIds: new Set(threads(60).map((c) => c.id)) }
    const window = (highlighted: number) =>
      windowThreads(threads(60), folded, highlighted, false, { textWidth, viewportRows: 100, grouped: false }).window
    expect(window(0).items).toHaveLength(24)
    expect(window(23).before).toBe(0)
    expect(window(24).before).toBe(23)
  })

  test("starts two threads above the highlight before the panel's rows are known", () => {
    expect(first(threads(8), 5, 0)).toBe("c3")
    expect(first(threads(8), 1, 0)).toBe("c0")
  })

  test("is the one flash labels", () => {
    const comments = [comment("l1", 1, undefined, long), comment("l2", 2, undefined, long), comment("x1", 10), comment("x2", 11), comment("t", 12)]
    for (const viewportRows of [0, 18, 40]) {
      const budget = { textWidth, viewportRows, grouped: false }
      const { window } = windowThreads(comments, NO_FOLDS, 4, false, budget)
      expect(visibleOverlayCommentIds(comments, NO_FOLDS, 4, false, budget)).toEqual(panelStops(window.items).map((c) => c.id))
    }
  })
})
