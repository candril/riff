import { test, expect, describe } from "bun:test"
import {
  createInitialState,
  openInlineCommentOverlay,
  expandThreadFor,
  getInlineCommentOverlayDisplayOrder,
  highlightInlineComment,
  setThreadResolved,
  toggleInlineCommentOverlayExpand,
  toggleInlineCommentOverlayShelf,
  type AppState,
} from "./state"
import type { Comment } from "./types"
import { shelfId } from "./utils/threads"

function comment(id: string, resolved: boolean, inReplyTo?: string): Comment {
  return {
    id,
    filename: "src/app.ts",
    line: 42,
    side: "RIGHT",
    body: id,
    createdAt: "2026-01-10T10:00:00Z",
    status: "synced",
    author: "alice",
    inReplyTo,
    isThreadResolved: resolved,
  }
}

function panelOn(comments: Comment[], line = 42): AppState {
  const state = { ...createInitialState([], [], "local", "local changes"), comments }
  return openInlineCommentOverlay(state, "src/app.ts", line, "RIGHT", "view")
}

const SHELF = shelfId("src/app.ts")
const order = (state: AppState) => getInlineCommentOverlayDisplayOrder(state).map((c) => c.id)
const highlighted = (state: AppState) => order(state)[state.inlineCommentOverlay.highlightedIndex]

const resolved = [comment("a1", true), comment("a2", true, "a1")]
const open = [comment("b1", false), comment("b2", false, "b1")]

describe("arriving at a thread that is folded shut", () => {
  test("a resolved thread opens, replies and all", () => {
    const state = expandThreadFor(panelOn(resolved), "a2")

    expect(order(state)).toEqual([SHELF, "a1", "a2"])
  })

  test("a resolved thread on a closed shelf has the shelf opened for it", () => {
    const closed = toggleInlineCommentOverlayShelf(panelOn(resolved), "src/app.ts")
    expect(order(closed)).toEqual([SHELF])

    expect(order(expandThreadFor(closed, "a2"))).toEqual([SHELF, "a1", "a2"])
  })

  test("one that is already open is left alone — the set flips the default", () => {
    const state = expandThreadFor(panelOn(open), "b2")

    expect(getInlineCommentOverlayDisplayOrder(state).map((c) => c.id)).toEqual(["b1", "b2"])
  })

  test("one the reader folded by hand is opened again, having been asked for", () => {
    const folded = toggleInlineCommentOverlayExpand(panelOn(open), "b1")
    expect(getInlineCommentOverlayDisplayOrder(folded).map((c) => c.id)).toEqual(["b1"])

    expect(
      getInlineCommentOverlayDisplayOrder(expandThreadFor(folded, "b2")).map((c) => c.id)
    ).toEqual(["b1", "b2"])
  })

  test("a comment the panel does not hold changes nothing", () => {
    const state = panelOn(resolved)

    expect(expandThreadFor(state, "nope")).toBe(state)
  })
})

describe("a file's shelf of resolved threads", () => {
  const later = (id: string, line: number, isThreadResolved: boolean): Comment => ({ ...comment(id, isThreadResolved), line })
  // A resolved thread above an open one, and another below it.
  const mixed = [later("r1", 10, true), later("o1", 20, false), later("r2", 30, true)]

  test("comes under the file's open threads, as one stop", () => {
    const state = panelOn(mixed, 20)
    expect(order(state)).toEqual(["o1", SHELF])
    expect(getInlineCommentOverlayDisplayOrder(state)[1]).toMatchObject({ filename: "src/app.ts", shelf: { resolved: 2 } })
    expect(highlighted(state)).toBe("o1")
  })

  test("opens to its threads, each folded to its first comment, and closes again with the highlight on its row", () => {
    const opened = toggleInlineCommentOverlayShelf(panelOn(mixed, 20), "src/app.ts")
    expect(order(opened)).toEqual(["o1", SHELF, "r1", "r2"])
    expect(highlighted(opened)).toBe(SHELF)

    const onLast = { ...opened, inlineCommentOverlay: { ...opened.inlineCommentOverlay, highlightedIndex: 3 } }
    const closed = toggleInlineCommentOverlayShelf(onLast, "src/app.ts")
    expect(order(closed)).toEqual(["o1", SHELF])
    expect(highlighted(closed)).toBe(SHELF)
  })

  test("is open when the panel opens on a resolved thread's line, with that thread highlighted", () => {
    const state = panelOn(mixed, 30)
    expect(order(state)).toEqual(["o1", SHELF, "r1", "r2"])
    expect(highlighted(state)).toBe("r2")
  })

  test("takes the highlight for a comment it holds while closed", () => {
    const state = highlightInlineComment(panelOn(mixed, 20), "r2")
    expect(highlighted(state)).toBe(SHELF)
  })

  test("is one per file, each under its own file's open threads", () => {
    const other = { ...later("x1", 5, true), filename: "src/b.ts" }
    expect(order(panelOn([...mixed, other], 20))).toEqual(["o1", SHELF, shelfId("src/b.ts")])
  })

  test("takes a thread resolved under the highlight, which stays at its index on what comes next", () => {
    const two = [later("o1", 20, false), later("o2", 25, false), later("r2", 30, true)]
    const state = setThreadResolved(panelOn(two, 20), "o1", true)
    expect(order(state)).toEqual(["o2", SHELF])
    expect(highlighted(state)).toBe("o2")
  })

  test("gives up a thread reopened on it, and the highlight goes with that thread", () => {
    const state = setThreadResolved(panelOn(mixed, 30), "r2", false)
    expect(order(state)).toEqual(["o1", "r2", SHELF, "r1"])
    expect(highlighted(state)).toBe("r2")
  })

  test("keeps the highlight on its comment when a thread above it is resolved", () => {
    const two = [later("o1", 20, false), later("o2", 25, false)]
    const state = setThreadResolved(panelOn(two, 25), "o1", true)
    expect(order(state)).toEqual(["o2", SHELF])
    expect(highlighted(state)).toBe("o2")
  })

  test("a thread opened in full on the shelf is an open thread in full once reopened, not one folded by hand", () => {
    const unfolded = toggleInlineCommentOverlayExpand(panelOn(resolved), "a1")
    expect(order(unfolded)).toEqual([SHELF, "a1", "a2"])
    const reopened = setThreadResolved(unfolded, "a1", false)
    expect(order(reopened)).toEqual(["a1", "a2"])
    expect(reopened.inlineCommentOverlay.expandedThreadIds.size).toBe(0)
  })
})
