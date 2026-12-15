import type { Comment } from "../types"
import { panelItems, panelStops, type PanelItem, type ThreadFolds } from "../utils/threads"
import {
  estimatedThreadRows,
  FOLDED_THREAD_ROWS,
  gutterWidths,
  leadOf,
  leadRows,
  type StackItemKind,
  type ThreadRowBudget,
} from "./thread-rows-estimate"

export interface ThreadPanelWindow {
  items: PanelItem[]
  before: number
  after: number
}

/**
 * Decide which items to render for the highlighted comment: threads, and
 * the shelves of resolved ones.
 *
 * This doubles as the panel's scroll model. The clipping viewport keeps its
 * content pinned at the top, so what is drawn first is what is on screen.
 * The items are dealt into pages, each as many as fit the viewport by their
 * estimated height, and the window starts at the page the highlighted item
 * is on. Moving the highlight within a page therefore moves nothing else:
 * every row stays where it is, and only stepping past a page's last item
 * turns to the next. That item heads the next page too, so the thread the
 * reader came from is still there to be seen above the one arrived at. An
 * item taller than the viewport is a page of its own, and the last page
 * starts as far up as still fits, so the list ends at the panel's foot. `windowSize` caps how
 * many items mount at once, and so how many a page holds; the viewport
 * clips whatever runs past the bottom, and its edge rows count the items
 * hidden past each edge (`ThreadEdgeHints.tsx`).
 *
 * Before the viewport's rows are known there are no pages to deal, and the
 * window starts `WINDOW_LEAD` items above the highlighted one.
 *
 * Note this is thread-granular: navigating *within* a very tall thread
 * (many replies) doesn't re-scroll, so a deep reply in an oversized
 * thread can fall below the fold. Pixel-accurate scroll-off would need a
 * panel that reads real layout offsets (cf. the file tree island).
 */
export const WINDOW_LEAD = 2

/**
 * How many items are mounted at once. The viewport clips overflow, but
 * mounting hundreds of MarkdownRenderables is a measurable cost on first
 * paint.
 */
export function threadWindowSize(expanded: boolean): number {
  return expanded ? 80 : 24
}

/** The file an item is grouped under, and how it is drawn, which decide what leads it. */
export function stackItem(item: PanelItem): { filename: string; kind: StackItemKind } {
  if (item.kind === "shelf") return { filename: item.filename, kind: "shelf" }
  return { filename: item.thread.filename, kind: item.collapsed ? "folded" : "open" }
}

function holds(item: PanelItem, id: string): boolean {
  return item.kind === "shelf" ? item.stop.id === id : item.thread.comments.some((c) => c.id === id)
}

export function pickVisibleItems(
  items: PanelItem[],
  displayOrder: Comment[],
  highlightedIndex: number,
  windowSize: number,
  budget: ThreadRowBudget,
  gutters: ReadonlyMap<string, number>
): ThreadPanelWindow {
  const rows = { ...budget, gutters }
  const highlightedId = displayOrder[highlightedIndex]?.id
  const highlightedItemIdx = Math.max(0, highlightedId ? items.findIndex((item) => holds(item, highlightedId)) : 0)
  const start = budget.viewportRows <= 0
    ? Math.max(0, highlightedItemIdx - WINDOW_LEAD)
    : pageStart(items, highlightedItemIdx, windowSize, rows)
  const end = Math.min(items.length, start + windowSize)
  return {
    items: items.slice(start, end),
    before: start,
    after: items.length - end,
  }
}

/** The budget with each file's gutter, which a comment's text is wrapped beside. */
type RowBudget = ThreadRowBudget & { gutters: ReadonlyMap<string, number> }

/** The rows `items[index]` takes in a stack that starts at `items[start]`, what leads it included. */
function itemRows(items: readonly PanelItem[], index: number, start: number, budget: RowBudget): number {
  const item = items[index]!
  const above = index > start ? items[index - 1] : undefined
  const own = item.kind === "shelf"
    ? FOLDED_THREAD_ROWS
    : estimatedThreadRows(item.thread.comments, item.collapsed, budget.textWidth, budget.gutters.get(item.thread.filename) ?? 0, budget.keepAuthorRow)
  return leadRows(leadOf(stackItem(item), above && stackItem(above), budget.grouped)) + own
}

/** The rows each item of a stack takes, what leads it included, guessed where a body wraps. */
export function estimatedItemRows(items: readonly PanelItem[], budget: ThreadRowBudget, gutters: ReadonlyMap<string, number>): number[] {
  return items.map((_, index) => itemRows(items, index, 0, { ...budget, gutters }))
}

/** The first item of the page `target` is on. */
function pageStart(items: readonly PanelItem[], target: number, windowSize: number, budget: RowBudget): number {
  let start = 0
  while (start < items.length) {
    let last = start
    let rows = 0
    for (let index = start; index < Math.min(items.length, start + windowSize); index++) {
      rows += itemRows(items, index, start, budget)
      if (index > start && rows > budget.viewportRows) break
      last = index
    }
    if (last === items.length - 1) return lastPageStart(items, start, windowSize, budget)
    if (target <= last) return start
    // The page's last item heads the next one, unless it was the whole page.
    start = last > start ? last : start + 1
  }
  return 0
}

/**
 * Where the page that reaches the last item starts: as far above `start`
 * as still fits, so the end of the list sits at the panel's foot rather
 * than under rows of nothing.
 */
function lastPageStart(items: readonly PanelItem[], start: number, windowSize: number, budget: RowBudget): number {
  const fits = (from: number) => {
    if (items.length - from > windowSize) return false
    let rows = 0
    for (let index = from; index < items.length; index++) rows += itemRows(items, index, from, budget)
    return rows <= budget.viewportRows
  }
  let first = start
  while (first > 0 && fits(first - 1)) first--
  return first
}

/**
 * The panel's items, the entries j/k step through, and the window of items
 * drawn. `getInlineCommentOverlayDisplayOrder` builds the same entries from
 * the same `panelItems`, so j/k indices align with what is drawn.
 */
export function windowThreads(
  comments: Comment[],
  folds: ThreadFolds,
  highlightedIndex: number,
  expanded: boolean,
  budget: ThreadRowBudget
) {
  const items = panelItems(comments, folds)
  const displayOrder = panelStops(items)
  const gutters = gutterWidths(comments)
  const window = pickVisibleItems(items, displayOrder, highlightedIndex, threadWindowSize(expanded), budget, gutters)
  return { displayOrder, window, items, gutters }
}

/**
 * The rows the panel is drawing that can be jumped to, top to bottom (spec
 * 066).
 *
 * Flash labels what is on screen, and what is on screen is a window around
 * the highlight rather than every thread. The same window the panel draws,
 * so the two cannot disagree about which rows exist.
 */
export function visibleOverlayCommentIds(
  comments: Comment[],
  folds: ThreadFolds,
  highlightedIndex: number,
  expanded: boolean,
  budget: ThreadRowBudget
): string[] {
  const { window } = windowThreads(comments, folds, highlightedIndex, expanded, budget)
  return panelStops(window.items).map((comment) => comment.id)
}
