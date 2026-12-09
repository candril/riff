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

describe("the threads kept above the highlighted one", () => {
  const textWidth = threadTextWidth(48)
  // One paragraph that wraps to about thirty rows of a root's body column.
  const long = "word ".repeat(Math.ceil((textWidth * 30) / 5))
  const longThreads = [comment("l1", 1, undefined, long), comment("l2", 2, undefined, long)]
  const short = [comment("s1", 1), comment("s2", 2)]
  const target = comment("t", 3)
  const firstDrawn = (comments: Comment[], viewportRows: number) =>
    windowThreads(comments, NO_FOLDS, 2, false, { textWidth, viewportRows, grouped: false }).displayOrder.length > 0
      ? panelStops(windowThreads(comments, NO_FOLDS, 2, false, { textWidth, viewportRows, grouped: false }).window.items)[0]!.id
      : ""

  test("are none when the threads above would push it past the panel's foot", () => {
    expect(firstDrawn([...longThreads, target], 18)).toBe("t")
  })

  for (const viewportRows of [18, 40]) {
    test(`are two when two short threads fit in the rows the highlighted one leaves, ${viewportRows} rows`, () => {
      expect(firstDrawn([...short, target], viewportRows)).toBe("s1")
    })
  }

  test("are kept in a third of the panel when the highlighted thread fills it", () => {
    const tall = comment("t", 3, undefined, long)
    expect(firstDrawn([...short, tall], 18)).toBe("s2")
  })

  test("are only the nearer one when two do not fit", () => {
    expect(firstDrawn([longThreads[0]!, short[1]!, target], 18)).toBe("s2")
  })

  test("are two before the panel's rows are known", () => {
    expect(firstDrawn([...longThreads, target], 0)).toBe("l1")
  })

  test("are the ones flash labels too", () => {
    const comments = [...longThreads, comment("x1", 10), comment("x2", 11), target]
    for (const viewportRows of [0, 18, 40]) {
      const budget = { textWidth, viewportRows, grouped: false }
      const { window } = windowThreads(comments, NO_FOLDS, 4, false, budget)
      const drawn = panelStops(window.items).map((c) => c.id)
      expect(visibleOverlayCommentIds(comments, NO_FOLDS, 4, false, budget)).toEqual(drawn)
    }
  })
})
