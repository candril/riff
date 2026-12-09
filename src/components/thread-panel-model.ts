import type { Comment, ReactionSummary } from "../types"
import type { InlineCommentOverlayMode } from "../state"
import type { EmojiPickerState, MentionPickerState, SymbolPickerState } from "../features/inline-comment-overlay/composer-pickers-state"
import { colors, theme } from "../theme"
import { flashLabelCell } from "../vim-diff/flash-state"
import { extractCommentImages, type CommentImage } from "../utils/comment-images"
import { suggestionsInFileLanguage } from "../utils/suggestion-fence"
import { fitPicker, threadPanelPicker, type ThreadPanelPicker } from "./thread-panel-picker"
import { threadPanelHints, type Hint } from "./thread-panel-hints"
import { stackItem, windowThreads } from "./thread-panel-window"
import { REPLY_BODY_INDENT, REPLY_INDENT, ROOT_BODY_INDENT, threadLeads, threadTextWidth, type ThreadLead } from "./thread-rows-estimate"
import { displayAuthor } from "./display-author"
import { conversationLabel } from "../features/inline-comment-overlay/conversation"
import { anchoredLines } from "../features/inline-comment-overlay/hunk"
import { groupIntoThreads, threadRootId, type PanelItem, type Thread } from "../utils/threads"
import type { ReplyTarget } from "../features/inline-comment-overlay/reply-target"

export type { Hint } from "./thread-panel-hints"
export type { ThreadPanelPicker } from "./thread-panel-picker"
export { visibleOverlayCommentIds } from "./thread-panel-window"
export { displayAuthor } from "./display-author"

export interface ThreadPanelInput {
  comments: Comment[]
  /** Scope shown in the header — the user's currently selected file,
   *  or null in all-files view (header reads "all files"). */
  scopeFilename: string | null
  /** Anchor file for compose/edit mode (where a new comment lands). */
  composeFilename: string
  /** Anchor line for compose/edit mode. Ignored in view mode. */
  line: number
  /** The thread the composer answers, rather than starting one of its own (spec 081); null when it writes anything else. */
  replyTarget: ReplyTarget | null
  /** GitHub has no anchor for this line: what is written is a note. */
  note: boolean
  /** The composer writes to the PR's conversation (spec 119). */
  conversation?: boolean
  mode: InlineCommentOverlayMode
  /** Local diffs have nowhere to publish to — hints must not promise it. */
  appMode: "local" | "pr"
  /** Currently highlighted comment index in the displayOrder list. */
  highlightedIndex: number
  /** Comment id being edited (edit mode). */
  editingId: string | null
  /** A draft left on the composer's anchor line, waiting to be resumed
   *  (spec 061). Empty when there is none. */
  draft: string
  /** True when the panel itself is the focused surface — drives the
   *  header text's colour so it visibly differs from "panel open but
   *  user is driving the diff". */
  focused: boolean
  /** Wider layout (Ctrl-e). */
  expanded: boolean
  /** The panel's columns, which the diff beside it gives up. */
  width: number
  /** The rows the threads' viewport shows, from the screen's height; 0 while unknown. */
  viewportRows: number
  /**
   * The rows between the panel's header and the composer, from the screen's
   * height and the draft, so a picker opened in the frame the draft grows is
   * fitted to the composer it floats over in that frame. Null with no
   * composer, or none of them free.
   */
  pickerRoom: number | null
  /** Active @mention picker session (null when no `@<query>` trigger). */
  mentionPicker: MentionPickerState | null
  /** Active `:shortcode` session (spec 082). */
  emojiPicker: EmojiPickerState | null
  /** Full PR-participant pool — filtered against `mentionPicker.query`
   *  to produce the visible candidate list. Empty in local-diff mode. */
  mentionCandidates: readonly string[]
  /** Fragment currently being looked up on GitHub, or null when idle. */
  mentionSearchQuery: string | null
  /** The name being typed in an open code span (spec 114). */
  symbolPicker: SymbolPickerState | null
  /** The diff's names, filtered against `symbolPicker.query`; empty with no picker open. */
  symbolCandidates: readonly string[]
  /** Root comment ids the user has expanded (`za`). Resolved
   *  threads expand to show body + replies; outdated threads expand to
   *  reveal the stored diff hunk. */
  expandedThreadIds: ReadonlySet<string>
  /** The files whose shelf of resolved threads is open. */
  openShelves: ReadonlySet<string>
  /** Comments that arrived since the reader's last visit (spec 069). */
  unseenIds: ReadonlySet<string>
  /** The `/` filter over the panel's comments, and whether it is being typed. */
  filter: string
  filterInput: boolean
  /** The open-only toggle and how many threads it keeps out; null while it is off. */
  openOnly: { hidden: number } | null
  /** Flash labels by comment id, while `s` is labelling the panel (spec 066). */
  flashLabels: ReadonlyMap<string, string>
}

export interface ThreadPanelHeader {
  label: string
  /** The accepted `/` filter, shown beside the label; null when there is none. */
  filterText: string | null
  /** While `/` is open the header is the prompt, as it is in the tree. */
  filterInput: boolean
  /** Says the open-only toggle is on; it is cut before the count is. */
  note: string | null
  noteFg: string
  /** How many threads are open and how many resolved, or what the composer is doing; null while the prompt is open. */
  right: string | null
  labelFg: string
  rightFg: string
}

/** The header a file's threads sit under when the panel shows every file. */
export interface FileHeaderModel {
  gap: 0 | 1
  /** The path's directories, cut from the left where the row is too narrow. */
  dir: string
  name: string
  /** How many of the file's threads are open and how many resolved. */
  counts: string
}

/**
 * A thread's first row. An open thread is headed by its anchor: where it
 * is, its state, who started it and how long ago it was last written to. A
 * folded thread is that one row alone, with the start of what was said in
 * place of the age, and is a navigable item, so only it has a caret. A
 * file's shelf of resolved threads is such a row too, and says only how
 * many it holds.
 */
export interface ThreadHeaderModel {
  folded: boolean
  /** `✓ 3 resolved` on a shelf's row, whose caret says whether it is open; null on a thread's. */
  shelf: string | null
  gap: 0 | 1
  caret: string | null
  caretFg: string
  highlighted: boolean
  /**
   * Said in one shade: a resolved thread folded away, so the open ones
   * stand out, and while something is being written every thread but the
   * one it is written in.
   */
  dim: boolean
  /** The composer is answering this thread: its first row says so in place of the age. */
  replying: boolean
  /** Null on a conversation entry, which has no state. */
  glyph: { text: string; fg: string } | null
  /** The file where the panel is scoped to one, or what a conversation entry is; null under a file header. */
  label: string | null
  /** `:10`, or `:10-14` for a range; null on a conversation entry. */
  line: string | null
  /** The highlight is in this thread: its line is drawn as the diff draws its cursor line's number. */
  lit: boolean
  author: string
  /** `+2` for the replies; null without any. */
  replies: string | null
  preview: string | null
  age: string | null
  unseen: boolean
}

/** The code the highlighted thread is on, drawn under its first row. */
export interface ThreadCodeModel {
  /** The columns the line numbers are right-aligned in. */
  numberWidth: number
  lines: { number: string; sign: "+" | "-" | " "; text: string }[]
}

export interface ThreadCommentModel {
  key: string
  caret: string
  caretFg: string
  indent: 0 | 2
  author: string
  time: string
  /** Said only while GitHub does not have the comment as it stands here; null once synced. */
  status: Exclude<Comment["status"], "synced"> | null
  statusFg: string
  edited: boolean
  editing: boolean
  highlighted: boolean
  /** Its thread is not the one being written in. */
  dim: boolean
  bodyIndent: number
  bodyText: string
  images: CommentImage[]
  reactions: ReactionSummary[] | null
}

export interface ThreadModel {
  key: string
  /** Set on the first thread of a file's group. */
  file: FileHeaderModel | null
  header: ThreadHeaderModel
  /** Only on the thread the highlight is in, and only where its code was stored. */
  code: ThreadCodeModel | null
  /** Empty while the thread is collapsed. */
  comments: ThreadCommentModel[]
}

export interface ThreadPanelModel {
  header: ThreadPanelHeader
  /** How many threads lie past each edge of the window. */
  window: { before: number; after: number }
  threads: ThreadModel[]
  /** How many of the stack's rows each window thread takes, in order. */
  threadSizes: number[]
  empty: boolean
  emptyText: string
  /** `quote` is the last comment of the thread a reply answers, on a row under the label. */
  composer: { mode: "compose" | "edit"; label: string; quote: string | null } | null
  picker: ThreadPanelPicker
  /** Null while composing: the composer's keys would not fit the panel's width. */
  hints: Hint[] | null
}

export function threadPanelModel(input: ThreadPanelInput & { now: number }): ThreadPanelModel {
  const { comments, mode } = input
  const grouped = input.scopeFilename === null
  const textWidth = threadTextWidth(input.width)
  const { displayOrder, window } = windowThreads(
    comments,
    { toggledThreadIds: input.expandedThreadIds, openShelves: input.openShelves },
    input.highlightedIndex,
    input.expanded,
    { textWidth, viewportRows: input.viewportRows, grouped },
    mode !== "compose" || input.replyTarget !== null
  )
  const highlighted = displayOrder[input.highlightedIndex]
  const isComposing = mode === "compose" || mode === "edit"
  const all = groupIntoThreads(comments)
  const writing = writingIn(input)
  // The thread the reader is on: the one written in while the composer is open, else the highlight's.
  const currentRootId = writing
    ? writing.rootId
    : highlighted && !highlighted.shelf && !highlighted.conversation
      ? threadRootId(comments, highlighted.id)
      : null
  const leads = threadLeads(window.items.map(stackItem), grouped)
  const threads = window.items.map((item, i) => {
    const lead = leads[i]!
    const file = lead.file ? fileHeader(stackItem(item).filename, all, lead, textWidth) : null
    const led = { file, gap: lead.gap, textWidth }
    // Nothing in the list is the highlight's while the composer has the keys.
    const highlightedId = isComposing ? undefined : highlighted?.id
    return item.kind === "shelf"
      ? shelfModel(item, input, highlightedId, led)
      : threadModel(item, input, highlightedId, led, writing, item.thread.id === currentRootId)
  })

  return {
    header: {
      label: input.scopeFilename ? basename(input.scopeFilename) : "all files",
      filterText: input.filter ? input.filter : null,
      filterInput: input.filterInput,
      note: input.openOnly ? `open only · ${input.openOnly.hidden} hidden` : null,
      noteFg: colors.secondary,
      right: input.filterInput
        ? null
        : isComposing
          ? mode === "edit"
            ? "Editing"
            : input.replyTarget
              ? "Replying"
              : "Composing"
          : threadCounts(all),
      labelFg: input.focused ? colors.primary : colors.textMuted,
      rightFg: theme.overlay0,
    },
    window: { before: window.before, after: window.after },
    threads,
    threadSizes: threads.map(threadRowCount),
    empty: comments.length === 0,
    // Hidden threads are still there; an empty panel that does not say so reads as a review without any.
    emptyText: input.openOnly && input.openOnly.hidden > 0
      ? "No open threads · H shows all"
      : "No comments in this file yet.",
    composer: isComposing
      ? {
          mode: mode === "edit" ? "edit" : "compose",
          label: composerLabel(input, highlighted),
          quote: input.replyTarget && mode === "compose" ? replyQuote(input.replyTarget.last) : null,
        }
      : null,
    picker: isComposing ? fitPicker(threadPanelPicker(input), input.pickerRoom) : null,
    hints: isComposing ? null : threadPanelHints(input, highlighted),
  }
}

/**
 * What the panel holds, for its header: the threads still open and the
 * resolved ones, which is what a reviewer has left and has done. The PR's
 * conversation has neither (spec 119), so a panel of only that counts its
 * comments.
 */
function threadCounts(threads: readonly Thread[]): string {
  const onCode = threads.filter((thread) => !thread.comments[0]!.conversation)
  if (onCode.length === 0 && threads.length > 0) return `${threads.length} comment${threads.length !== 1 ? "s" : ""}`
  const resolved = onCode.filter((thread) => thread.resolved).length
  const open = `${onCode.length - resolved} open`
  return resolved > 0 ? `${open} · ${resolved} resolved` : open
}

/** How many of the stack's children a thread takes: its file's header, its own first row, its code and its comments. */
export function threadRowCount(thread: ThreadModel): number {
  return (thread.file ? 1 : 0) + 1 + (thread.code ? 1 : 0) + thread.comments.length
}

function codeModel(root: Comment): ThreadCodeModel | null {
  const lines = anchoredLines(root)
  if (lines.length === 0) return null
  const numbers = lines.map((line) => (line.number === null ? "" : String(line.number)))
  return {
    numberWidth: Math.max(...numbers.map((number) => number.length)),
    // A tab has no width of its own in a cell grid.
    lines: lines.map((line, i) => ({ number: numbers[i]!, sign: line.sign, text: line.text.replaceAll("\t", "  ") })),
  }
}

function fileHeader(filename: string, threads: readonly Thread[], lead: ThreadLead, textWidth: number): FileHeaderModel {
  const ofFile = threads.filter((thread) => thread.filename === filename)
  // The conversation is on no file (spec 119), and its entries are not threads to resolve.
  if (filename === "") {
    return { gap: lead.fileGap, dir: "", name: "PR conversation", counts: String(ofFile.length) }
  }
  const resolved = ofFile.filter((thread) => thread.resolved).length
  const open = ofFile.length - resolved
  const counts = [open > 0 ? `${open} open` : null, resolved > 0 ? `${resolved} ✓` : null].filter(Boolean).join(" · ")
  const name = basename(filename)
  return {
    gap: lead.fileGap,
    dir: fitDir(filename.slice(0, filename.length - name.length), textWidth - Bun.stringWidth(name) - Bun.stringWidth(counts) - 2),
    name,
    counts,
  }
}

/** The directories of a path in `room` columns: what does not fit is cut from the left, since the near ones say most. */
function fitDir(dir: string, room: number): string {
  if (Bun.stringWidth(dir) <= room) return dir
  const parts = dir.split("/").filter(Boolean)
  while (parts.length > 0) {
    parts.shift()
    const cut = `…/${parts.map((part) => `${part}/`).join("")}`
    if (Bun.stringWidth(cut) <= room) return cut
  }
  return ""
}

/** A thread's state as one sign: resolved, outdated, not yet on GitHub, or open. */
function stateGlyph(thread: Thread): { text: string; fg: string } {
  const root = thread.comments[0]!
  if (thread.resolved) return { text: "✓", fg: theme.green }
  if (thread.outdated) return { text: "⊘", fg: theme.peach }
  if (root.status !== "synced") return { text: "◌", fg: getStatusColor(root.status) }
  return { text: "●", fg: colors.commentMarker }
}

function lineLabel(root: Comment): string {
  return root.startLine !== undefined && root.startLine < root.line ? `:${root.startLine}-${root.line}` : `:${root.line}`
}

/** `text` in `room` columns, its end given up for an ellipsis where it does not fit. */
function fitText(text: string, room: number): string {
  if (Bun.stringWidth(text) <= room) return text
  if (room <= 1) return ""
  let cut = text
  while (cut.length > 0 && Bun.stringWidth(cut) > room - 1) cut = cut.slice(0, -1)
  return `${cut.trimEnd()}…`
}

/** The first line of a comment that says anything, for a folded thread's row. */
function previewOf(comment: Comment): string {
  const text = extractCommentImages(comment.localEdit ?? comment.body).text
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? ""
}

/**
 * What the composer is written in, while it is open: the thread a reply
 * answers or an edited comment sits in, which keeps its colours while the
 * rest of the panel is dimmed. A new comment is in none of them.
 */
interface Writing {
  rootId: string | null
  /** The thread is being answered, so it is the thread that is marked, not one comment of it. */
  replying: boolean
}

function writingIn(input: ThreadPanelInput): Writing | null {
  if (input.mode === "compose") return { rootId: input.replyTarget?.root.id ?? null, replying: input.replyTarget !== null }
  if (input.mode === "edit") {
    return { rootId: input.editingId ? threadRootId(input.comments, input.editingId) : null, replying: false }
  }
  return null
}

function shelfModel(
  shelf: Extract<PanelItem, { kind: "shelf" }>,
  input: ThreadPanelInput,
  highlightedId: string | undefined,
  lead: { file: FileHeaderModel | null; gap: 0 | 1 }
): ThreadModel {
  const highlighted = shelf.stop.id === highlightedId
  const flashLabel = input.flashLabels.get(shelf.stop.id)
  return {
    key: shelf.stop.id,
    file: lead.file,
    header: {
      folded: true,
      shelf: `✓ ${shelf.threads.length} resolved`,
      gap: lead.gap,
      // The caret's cells say the fold; the row's shade says the highlight.
      caret: flashLabel !== undefined ? flashLabelCell(flashLabel) : shelf.open ? "▾ " : "▸ ",
      caretFg: caretFg(flashLabel, highlighted),
      highlighted,
      dim: true,
      replying: false,
      glyph: null,
      label: null,
      line: null,
      lit: false,
      author: "",
      replies: null,
      preview: null,
      age: null,
      unseen: shelf.threads.some((thread) => thread.comments.some((comment) => input.unseenIds.has(comment.id))),
    },
    code: null,
    comments: [],
  }
}

function threadModel(
  { thread, collapsed }: Extract<PanelItem, { kind: "thread" }>,
  input: ThreadPanelInput & { now: number },
  highlightedId: string | undefined,
  lead: { file: FileHeaderModel | null; gap: 0 | 1; textWidth: number },
  writing: Writing | null,
  current: boolean
): ThreadModel {
  const root = thread.comments[0]!
  const last = thread.comments[thread.comments.length - 1]!
  const written = writing !== null && writing.rootId === root.id
  const replying = written && writing.replying
  const dim = writing !== null && !written
  // A reply goes to the thread, whichever of its comments `r` was pressed on, so the thread's own row carries the mark.
  const highlighted = replying || (collapsed && root.id === highlightedId)
  const flashLabel = input.flashLabels.get(root.id)
  const glyph = root.conversation ? null : stateGlyph(thread)
  const label = root.conversation
    ? conversationLabel(root.conversation)
    : input.scopeFilename === null
      ? null
      : basename(root.filename)
  const line = root.conversation ? null : lineLabel(root)
  const author = displayAuthor(root.author || "you")
  const replies = thread.comments.length > 1 ? `+${thread.comments.length - 1}` : null
  const unseen = thread.comments.some((comment) => input.unseenIds.has(comment.id))
  // The folded row's cells ahead of the preview: the caret, the sign, where, who and how many, each with its space.
  const taken =
    CARET_WIDTH +
    (glyph ? 2 : 0) +
    Bun.stringWidth(`${label ?? ""}${line ?? ""}`) +
    2 +
    Bun.stringWidth(author) +
    (replies ? 1 + Bun.stringWidth(replies) : 0) +
    2 +
    (unseen ? 2 : 0)
  return {
    key: root.id,
    file: lead.file,
    header: {
      folded: collapsed,
      shelf: null,
      gap: lead.gap,
      caret: collapsed || replying ? caretContent(flashLabel, highlighted) : null,
      caretFg: caretFg(flashLabel, highlighted),
      highlighted,
      dim: dim || (collapsed && thread.resolved),
      replying,
      glyph,
      label,
      line,
      lit: current,
      author,
      replies,
      preview: collapsed ? fitText(previewOf(root), lead.textWidth - taken) : null,
      age: collapsed || replying ? null : formatTimeAgo(last.createdAt, input.now),
      unseen,
    },
    code: current && !root.conversation ? codeModel(root) : null,
    comments: collapsed
      ? []
      : thread.comments.map((comment, i) =>
          commentModel(comment, i === 0, input, written && input.mode === "edit" ? input.editingId ?? undefined : highlightedId, dim)
        ),
  }
}

function commentModel(
  comment: Comment,
  isRoot: boolean,
  input: ThreadPanelInput & { now: number },
  highlightedId: string | undefined,
  dim: boolean
): ThreadCommentModel {
  const highlighted = comment.id === highlightedId
  const label = input.flashLabels.get(comment.id)
  const body = extractCommentImages(comment.localEdit ?? comment.body)
  return {
    key: comment.id,
    caret: caretContent(label, highlighted),
    caretFg: caretFg(label, highlighted),
    indent: isRoot ? 0 : REPLY_INDENT,
    author: displayAuthor(comment.author || "you"),
    time: formatTimeAgo(comment.createdAt, input.now),
    status: comment.status === "synced" ? null : comment.status,
    statusFg: getStatusColor(comment.status),
    edited: comment.localEdit !== undefined,
    editing: comment.id === input.editingId,
    highlighted,
    dim,
    bodyIndent: isRoot ? ROOT_BODY_INDENT : REPLY_BODY_INDENT,
    bodyText: suggestionsInFileLanguage(body.text, comment.filename),
    images: body.images,
    // Copies: the island's store reconciles into the reactions it holds, and
    // those would otherwise be the state's own, shared with the state before.
    reactions:
      comment.reactions !== undefined && comment.reactions.length > 0
        ? comment.reactions.map((reaction) => ({ ...reaction }))
        : null,
  }
}

function composerLabel(input: ThreadPanelInput, highlighted: Comment | undefined): string {
  const { mode, note, replyTarget, line, composeFilename } = input
  if (input.conversation) return mode === "edit" ? "Editing PR comment" : "Reply to the conversation"
  const composeFile = basename(composeFilename)
  const onALineWithAThread =
    highlighted !== undefined && highlighted.line === line && highlighted.filename === composeFilename
  // A note says so before anything is typed. Finding out at publish time
  // that a comment can never be published is finding out too late.
  return mode === "edit"
    ? "Editing comment"
    : note
      ? `Note @ ${composeFile}:${line} — local only, never published`
      : replyTarget
        ? `↳ ${threadOwner(replyTarget.root)} thread · ${basename(replyTarget.root.filename)}${lineLabel(replyTarget.root)}`
        : onALineWithAThread
          ? `New thread @ ${composeFile}:${line}`
          : `New comment @ ${composeFile}:${line}`
}

/** Whose thread a reply answers, by who started it: `alice's`, or `your` for one written here. */
function threadOwner(root: Comment): string {
  const author = root.author ?? ""
  return author === "" || author === "@you" ? "your" : `${author.replace(/^@/, "")}'s`
}

/** The comment a reply follows, as one line: who, and the first thing they said. */
function replyQuote(last: Comment): string {
  return `> ${displayAuthor(last.author || "you")}: ${previewOf(last)}`
}

export function getStatusColor(status: Comment["status"]): string {
  switch (status) {
    case "local":
      return colors.commentLocal
    case "pending":
      return colors.commentPending
    case "synced":
      return colors.commentSynced
    default:
      return colors.textDim
  }
}

export function formatTimeAgo(isoDate: string, now: number): string {
  const date = new Date(isoDate)
  const diffMs = now - date.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  const diffHours = Math.floor(diffMins / 60)
  const diffDays = Math.floor(diffHours / 24)

  if (diffMins < 1) return "now"
  if (diffMins < 60) return `${diffMins}m`
  if (diffHours < 24) return `${diffHours}h`
  if (diffDays < 7) return `${diffDays}d`
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`
  return date.toLocaleDateString([], { month: "short", day: "numeric" })
}

const CARET_WIDTH = 2

/** The row's two-cell lead: its flash label while labelling, else the caret. */
export function caretContent(label: string | undefined, highlighted: boolean): string {
  if (label !== undefined) return flashLabelCell(label)
  return highlighted ? "▸ " : "  "
}

function caretFg(label: string | undefined, highlighted: boolean): string {
  if (label !== undefined) return colors.flashLabel
  return highlighted ? theme.blue : theme.overlay0
}

function basename(path: string): string {
  return path.split("/").pop() || path
}
