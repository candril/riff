import type { Comment } from "../types"
import { extractCommentImages } from "../utils/comment-images"
import { wordWrapRows } from "./word-wrap-rows"
import { isPendingRow } from "../features/agent-threads/adapter"

/** The thread panel host's side padding (`app/thread-panel.tsx`). */
export const PANEL_PADDING_X = 1
/** The threads' viewport's side padding (`ThreadPanelView.tsx`). */
export const VIEWPORT_PADDING_X = 2
/** The cells every row leads with: the caret on the highlighted one, a flash label, or nothing. */
export const CARET_WIDTH = 2
/** The columns between a thread's line and what its comments say. */
export const GUTTER_GAP = 2

/** The composer's box pads its surface by a row above and below, and a column on either side (`ThreadPanelView.tsx`). */
export const COMPOSER_PADDING_Y = 1
export const COMPOSER_PADDING_X = 1
/** The composer's surface pads its label and textarea by a column on either side. */
export const COMPOSER_SURFACE_PADDING_X = 1
/** The label row above the composer's textarea. */
const COMPOSER_LABEL_ROWS = 1
/** The row under the label that quotes what a reply follows. */
const COMPOSER_QUOTE_ROWS = 1
/** The rows the composer's textarea grows to with its text before it scrolls (`CommentComposer.tsx`). */
export const COMPOSER_MAX_ROWS = 12

/** A folded thread is its one row, as a shelf is. */
export const FOLDED_THREAD_ROWS = 1
/** A comment's author row, above its body. */
const AUTHOR_ROWS = 1
/** The blank row over every comment but the first of a stack. */
const COMMENT_GAP = 1

/**
 * What the window of threads is chosen by: the columns the comment stack is
 * laid out in, the rows its viewport shows, 0 while they are unknown, and
 * whether the stack is grouped by file.
 */
export interface ThreadRowBudget {
  textWidth: number
  viewportRows: number
  /** The threads come under file headers, which take rows of their own. */
  grouped: boolean
  /** An agent message whose author row stays though its author spoke just before: it carries the agent's state (`authorRowShown`). */
  keepAuthorRow?: (comment: Comment) => boolean
}

/**
 * Whether a comment is drawn with its author row. In an agent thread (spec
 * 121) a run of messages by one author reads as one: only the first of the
 * run says who, unless the row has an agent's state to carry, or the
 * message is the row an agent is still answering in. A review comment
 * always has its row.
 */
export function authorRowShown(comment: Comment, previous: Comment | undefined, keep?: (comment: Comment) => boolean): boolean {
  if (comment.kind !== "agent" || previous === undefined) return true
  if (isPendingRow(comment.id) || keep?.(comment)) return true
  return comment.author !== previous.author
}

/** The columns of the panel's comment stack, inside the host's and the viewport's padding. */
export function threadTextWidth(panelWidth: number): number {
  return Math.max(1, panelWidth - 2 * PANEL_PADDING_X - 2 * VIEWPORT_PADDING_X)
}

/** The columns of the composer's textarea in a panel `panelWidth` wide. */
export function composerColumns(panelWidth: number): number {
  return Math.max(1, panelWidth - 2 * (PANEL_PADDING_X + COMPOSER_PADDING_X + COMPOSER_SURFACE_PADDING_X))
}

/**
 * The rows the composer takes in a panel `panelWidth` wide while `text` is
 * in it: its padding and label, the quote row of a reply (`quoted`), and
 * its textarea's lines, each word-wrapped to the textarea's columns as the
 * textarea wraps them, up to the rows the textarea grows to.
 */
export function composerRows(text: string, panelWidth: number, quoted: boolean): number {
  const columns = composerColumns(panelWidth)
  const lines = text.split("\n").reduce((rows, line) => rows + wordWrapRows(line, columns), 0)
  const head = COMPOSER_LABEL_ROWS + (quoted ? COMPOSER_QUOTE_ROWS : 0)
  return 2 * COMPOSER_PADDING_Y + head + Math.min(COMPOSER_MAX_ROWS, lines)
}

/**
 * The rows the threads' viewport shows in a panel `panelRows` tall: less
 * the header and the viewport's padding rows, and below them the key hints
 * or, while a comment is being written, the composer's `composer` rows in
 * their place.
 */
export function threadViewportRows(panelRows: number, composer: number | null): number {
  return Math.max(0, panelRows - 1 - (composer ?? 1) - 2)
}

/** Where a thread is in its file: `:10`, or `:10-14` for a range. */
/**
 * A thread on no line: the PR's conversation (spec 119), or an agent thread
 * about the PR as a whole (spec 121), whose empty file name lists it first.
 */
export function onNoLine(comment: Pick<Comment, "conversation" | "kind" | "filename">): boolean {
  return comment.conversation !== undefined || (comment.kind === "agent" && comment.filename === "")
}

export function lineLabel(root: Comment): string {
  return root.startLine !== undefined && root.startLine < root.line ? `:${root.startLine}-${root.line}` : `:${root.line}`
}

/**
 * The gutter each file's threads say their line in, by filename: as wide
 * as the file's widest line and the gap after it, so every comment on the
 * file starts in one column whichever thread it is in. It is measured over
 * all the panel's comments, not the ones drawn, so the column does not move
 * as the panel pages. The PR's conversation is on no line and has none.
 */
export function gutterWidths(comments: readonly Comment[]): Map<string, number> {
  const widths = new Map<string, number>()
  for (const comment of comments) {
    if (comment.inReplyTo || onNoLine(comment)) continue
    const width = Bun.stringWidth(lineLabel(comment)) + GUTTER_GAP
    widths.set(comment.filename, Math.max(widths.get(comment.filename) ?? 0, width))
  }
  return widths
}

/** What a row draws ahead of a comment's text: the caret's cells and its file's gutter. */
export function textIndent(gutter: number): number {
  return CARET_WIDTH + gutter
}

/**
 * A comment's rows as the panel draws it, guessed from its text where no
 * layout can be read: the author row, each non-blank body line wrapped by
 * word to the body's columns, a row for each image it names and one for its
 * reactions. Fenced code is drawn unwrapped, so each of its lines is one
 * row; the rest of markdown is not modelled.
 */
function commentRows(comment: Comment, textWidth: number, gutter: number, authorRow = true): number {
  const bodyWidth = Math.max(1, textWidth - textIndent(gutter))
  const body = extractCommentImages(comment.localEdit ?? comment.body)
  let rows = 0
  let fenced = false
  for (const line of body.text.split("\n")) {
    const fence = /^\s*(```|~~~)/.test(line)
    if (line.trim() !== "") rows += fenced || fence ? 1 : wordWrapRows(line, bodyWidth)
    if (fence) fenced = !fenced
  }
  const reactions = comment.reactions?.some((reaction) => reaction.count > 0 || reaction.viewerHasReacted) ? 1 : 0
  // A message without its author row still has a row: its text starts on the row the author's would be.
  return Math.max(1, (authorRow ? AUTHOR_ROWS : 0) + rows + body.images.length + reactions)
}

/**
 * The rows from a comment's top to the next entry's, for an entry no layout
 * can be read for: its own rows and the blank row that parts it from what
 * follows, as a shelf's stop is the shelf's row and a blank one. `gutter`
 * is the comment's file's; `previous` the comment before it in its thread.
 */
export function estimatedCommentRows(comment: Comment, textWidth: number, gutter: number, previous?: Comment): number {
  if (comment.shelf) return 1 + FOLDED_THREAD_ROWS
  return COMMENT_GAP + commentRows(comment, textWidth, gutter, authorRowShown(comment, previous))
}

/** A thread's own rows, without what leads it: its one row while folded, every comment while open. */
export function estimatedThreadRows(
  comments: readonly Comment[],
  folded: boolean,
  textWidth: number,
  gutter: number,
  keepAuthorRow?: (comment: Comment) => boolean
): number {
  if (folded) return FOLDED_THREAD_ROWS
  return comments.reduce(
    (rows, comment, i) => rows + commentRows(comment, textWidth, gutter, authorRowShown(comment, comments[i - 1], keepAuthorRow)),
    (comments.length - 1) * COMMENT_GAP
  )
}

/** What is drawn above a thread: its file's header where it starts the file's group, and the blank rows. */
export interface ThreadLead {
  file: boolean
  /** The blank rows above the file header. */
  fileGap: 0 | 2
  /** The blank row above the item's own first row. */
  gap: 0 | 1
}

/** How an item of the stack is drawn: an open thread, a thread folded to one row, or a shelf's row. */
export type StackItemKind = "open" | "folded" | "shelf"

/**
 * What leads each item of a stack that starts with the first of them. The
 * rhythm is the same everywhere and depends on nothing but what the items
 * are: one blank row parts two items, and a file's header from its first;
 * two part a file's header from the file above, so a header reads with the
 * threads under it. Only a folded thread under another, or under the shelf
 * that lists it, has none: those rows are a list. `grouped` says the items
 * come under file headers, as they do when the panel shows every file.
 */
export function threadLeads(items: readonly { filename: string; kind: StackItemKind }[], grouped: boolean): ThreadLead[] {
  return items.map((item, i) => leadOf(item, items[i - 1], grouped))
}

/** What leads `item` under `above`, or at the top of the stack with nothing above it. */
export function leadOf(
  item: { filename: string; kind: StackItemKind },
  above: { filename: string; kind: StackItemKind } | undefined,
  grouped: boolean
): ThreadLead {
  const file = grouped && (!above || above.filename !== item.filename)
  const listed = item.kind === "folded" && above !== undefined && above.kind !== "open" && !file
  const gap = file ? 1 : !above || listed ? 0 : 1
  return { file, fileGap: file && above ? 2 : 0, gap }
}

export function leadRows(lead: ThreadLead): number {
  return (lead.file ? 1 + lead.fileGap : 0) + lead.gap
}
