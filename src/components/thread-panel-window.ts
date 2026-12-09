import { anchoredLines } from "../features/inline-comment-overlay/hunk"
import type { Comment } from "../types"
import { panelItems, panelStops, type PanelItem, type ThreadFolds } from "../utils/threads"
import {
  estimatedThreadRows,
  FOLDED_THREAD_ROWS,
  leadRows,
  threadLeads,
  type StackItemKind,
  type ThreadRowBudget,
} from "./thread-rows-estimate"

export interface ThreadPanelWindow {
  items: PanelItem[]
  before: number
  after: number
}

/**
 * Decide which items to render around the highlighted comment: threads,
 * and the shelves of resolved ones.
 *
 * This doubles as the panel's scroll model. The clipping viewport keeps its
 * content pinned at the top — only content near the top of the column is
 * on-screen. So we render *starting* a little above the highlighted item:
 * that keeps it near the top of the viewport with some preceding context
 * and, because the start point follows the cursor, the view scrolls as the
 * user moves through threads with j/k. The items kept above are at most
 * `WINDOW_LEAD`, and only as many as fit, by their estimated height, in the
 * rows the highlighted item leaves free of the viewport, so a long thread
 * above cannot push the highlighted one past the bottom edge. They always
 * get at least a third of the viewport: a highlighted thread taller than
 * the panel is read from its top anyway, and context above it still helps.
 * Before the viewport's rows are known it keeps `WINDOW_LEAD`. `windowSize`
 * caps how many items mount at once — the viewport clips whatever runs
 * past the bottom, and its edge rows count the items hidden past each
 * edge (`ThreadEdgeHints.tsx`).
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
  codeShown: boolean
): ThreadPanelWindow {
  const highlightedId = displayOrder[highlightedIndex]?.id
  const highlightedItemIdx = highlightedId ? items.findIndex((item) => holds(item, highlightedId)) : 0
  const start = Math.max(0, highlightedItemIdx - leadAbove(items, highlightedItemIdx, budget, codeShown))
  const end = Math.min(items.length, start + windowSize)
  return {
    items: items.slice(start, end),
    before: start,
    after: items.length - end,
  }
}

/**
 * The rows each item of a stack takes, what leads it included, guessed
 * where a body wraps. The thread at `codeItemIdx` also draws the code it is
 * on; -1 when none does.
 */
export function estimatedItemRows(items: readonly PanelItem[], codeItemIdx: number, budget: ThreadRowBudget): number[] {
  const leads = threadLeads(items.map(stackItem), budget.grouped)
  return items.map((item, index) => {
    const own = item.kind === "shelf"
      ? FOLDED_THREAD_ROWS
      : estimatedThreadRows(item.thread.comments, item.collapsed, budget.textWidth) +
        (index === codeItemIdx ? anchoredLines(item.thread.comments[0]!).length : 0)
    return leadRows(leads[index]!) + own
  })
}

function leadAbove(items: PanelItem[], highlightedItemIdx: number, budget: ThreadRowBudget, codeShown: boolean): number {
  if (budget.viewportRows <= 0) return WINDOW_LEAD
  const itemRows = estimatedItemRows(items, codeShown ? highlightedItemIdx : -1, budget)
  const room = Math.max(Math.floor(budget.viewportRows / 3), budget.viewportRows - (itemRows[highlightedItemIdx] ?? 0))
  let lead = 0
  let rows = 0
  while (lead < WINDOW_LEAD && highlightedItemIdx - lead - 1 >= 0) {
    rows += itemRows[highlightedItemIdx - lead - 1]!
    if (rows > room) break
    lead++
  }
  return lead
}

/**
 * The panel's items, the entries j/k step through, and the window of items
 * drawn. `getInlineCommentOverlayDisplayOrder` builds the same entries from
 * the same `panelItems`, so j/k indices align with what is drawn.
 * `codeShown` says the highlighted thread draws the code it is on, which
 * it does but while a new comment is written, when no thread is the
 * reader's.
 */
export function windowThreads(
  comments: Comment[],
  folds: ThreadFolds,
  highlightedIndex: number,
  expanded: boolean,
  budget: ThreadRowBudget,
  codeShown = true
) {
  const items = panelItems(comments, folds)
  const displayOrder = panelStops(items)
  const window = pickVisibleItems(items, displayOrder, highlightedIndex, threadWindowSize(expanded), budget, codeShown)
  return { displayOrder, window, items }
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
