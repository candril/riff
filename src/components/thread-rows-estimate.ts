import type { Comment } from "../types"
import { wordWrapRows } from "./word-wrap-rows"

/** The thread panel host's side padding (`app/thread-panel.tsx`). */
export const PANEL_PADDING_X = 1
/** The threads' viewport's side padding (`ThreadPanelView.tsx`). */
export const VIEWPORT_PADDING_X = 2
/** Where a body starts within its comment row, past the caret's cells and two more; a reply's row is itself indented. */
export const ROOT_BODY_INDENT = 4
export const REPLY_INDENT = 2
export const REPLY_BODY_INDENT = 4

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
/** An open thread's anchor row, above its comments. */
const ANCHOR_ROWS = 1
/** A comment's author row, above its body. */
const AUTHOR_ROWS = 1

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

/**
 * A comment's rows as the panel draws it, guessed from its text where no
 * layout can be read: the author row, then each non-blank body line wrapped
 * to the body's columns. Fenced code is drawn unwrapped, so each of its
 * lines is one row; the rest of markdown is not modelled.
 */
function commentRows(comment: Comment, textWidth: number): number {
  const bodyWidth = Math.max(1, textWidth - (comment.inReplyTo ? REPLY_INDENT + REPLY_BODY_INDENT : ROOT_BODY_INDENT))
  let rows = 0
  let fenced = false
  for (const line of (comment.localEdit ?? comment.body).split("\n")) {
    const fence = /^\s*(```|~~~)/.test(line)
    if (line.trim() !== "") rows += fenced || fence ? 1 : Math.ceil(Bun.stringWidth(line) / bodyWidth)
    if (fence) fenced = !fenced
  }
  return AUTHOR_ROWS + Math.max(1, rows)
}

/**
 * The rows from a comment's top to the next entry's, for an entry no layout
 * can be read for: a thread's first comment carries the blank row and the
 * anchor above it, and a shelf's stop is the blank row and the shelf's row.
 */
export function estimatedCommentRows(comment: Comment, textWidth: number): number {
  if (comment.shelf) return 1 + FOLDED_THREAD_ROWS
  return (comment.inReplyTo ? 0 : 1 + ANCHOR_ROWS) + commentRows(comment, textWidth)
}

/** A thread's own rows, without what leads it: its one row while folded, its anchor and every comment while open. */
export function estimatedThreadRows(comments: readonly Comment[], folded: boolean, textWidth: number): number {
  if (folded) return FOLDED_THREAD_ROWS
  return comments.reduce((rows, comment) => rows + commentRows(comment, textWidth), ANCHOR_ROWS)
}

/** What is drawn above a thread: its file's header where it starts the file's group, and the blank rows. */
export interface ThreadLead {
  file: boolean
  /** The blank row above the file header. */
  fileGap: 0 | 1
  /** The blank row above the thread's own first row. */
  gap: 0 | 1
}

/** How an item of the stack is drawn: an open thread, a thread folded to one row, or a shelf's row. */
export type StackItemKind = "open" | "folded" | "shelf"

/**
 * What leads each item of a stack that starts with the first of them. A
 * blank row parts two items, but not a folded thread from the folded
 * thread or the shelf's row above it, which read as a list, and not an item
 * from the file header it sits under. `grouped` says the items come under
 * file headers, as they do when the panel shows every file.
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
  const listed = item.kind === "folded" && above !== undefined && above.kind !== "open"
  const gap = !above || file || listed ? 0 : 1
  return { file, fileGap: file && above ? 1 : 0, gap }
}

export function leadRows(lead: ThreadLead): number {
  return (lead.file ? 1 + lead.fileGap : 0) + lead.gap
}
