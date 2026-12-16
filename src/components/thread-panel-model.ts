import type { Comment, ConversationRef, ReactionSummary } from "../types"
import type { InlineCommentOverlayMode } from "../state"
import type { EmojiPickerState, MentionPickerState, SymbolPickerState } from "../features/inline-comment-overlay/composer-pickers-state"
import { colors, theme } from "../theme"
import { flashLabelCell } from "../vim-diff/flash-state"
import { extractCommentImages, type CommentImage } from "../utils/comment-images"
import { suggestionsInFileLanguage } from "../utils/suggestion-fence"
import type { AtPicker } from "./at-picker"
import { fitPicker, threadPanelPicker, type ThreadPanelPicker } from "./thread-panel-picker"
import { fitPanelHints, threadPanelHints, type Hint } from "./thread-panel-hints"
import { stackItem, windowThreads } from "./thread-panel-window"
import { authorRowShown, CARET_WIDTH, GUTTER_GAP, lineLabel, onNoLine, textIndent, threadLeads, threadTextWidth, type ThreadLead } from "./thread-rows-estimate"
import { conversationLabel } from "../features/inline-comment-overlay/conversation"
import { authorColour, isViewer } from "./author-colour"
import type { Segment } from "./pr-info-conversation-parts"
import { groupIntoThreads, threadRootId, type PanelItem, type Thread } from "../utils/threads"
import type { ReplyTarget } from "../features/inline-comment-overlay/reply-target"
import { isPendingRow, type AgentThreadStatus } from "../features/agent-threads/adapter"
import { STOPPED } from "../features/agent-threads/types"

export type { Hint } from "./thread-panel-hints"
export type { ThreadPanelPicker } from "./thread-panel-picker"
export { visibleOverlayCommentIds } from "./thread-panel-window"
export { displayAuthor } from "./display-author"

export interface ThreadPanelInput {
  comments: Comment[]
  /** The GitHub user riff runs as, once known: whose comments are named in the viewer's colour. */
  viewer: string | null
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
  /** The agent composer's `/` command list (spec 121), drawn in the mention picker's place. */
  commandPicker?: AtPicker | null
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
  /**
   * Set on the agent panel (spec 121): what each agent's row says, by its
   * id: the pending row an agent answers in, and opencode's last answer
   * once it is done. Absent on the human panel, which never lists an
   * agent thread.
   */
  agent?: {
    statuses: ReadonlyMap<string, AgentThreadStatus>
    /** The first line of the range a new agent thread is started on, where it spans several. */
    startLine?: number
    /** The opencode session `/opencode` goes to, by title; null with none linked. */
    session?: string | null
  }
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
  gap: 0 | 2
  /** The path's directories, cut from the left where the row is too narrow. */
  dir: string
  name: string
  /** How many of the file's threads are open and how many resolved, the resolved ones in the colour of done. */
  counts: Segment[]
}

/**
 * An item that is one row: a folded thread, which says where it is, who
 * started it and how it starts, or a file's shelf of resolved threads,
 * which says only how many it holds. Either is a stop for the highlight.
 */
export interface ThreadRowModel {
  /** `3 resolved` on a shelf's row, drawn after a `✓`, whose caret says whether it is open; null on a thread's. */
  shelf: string | null
  gap: 0 | 1
  caret: string
  caretFg: string
  highlighted: boolean
  /** Any thread but the one being written in: every colour gives way to one grey. */
  dim: boolean
  /** A resolved thread: said quietly, but for who started it. */
  muted: boolean
  /** The thread's line, padded to its file's gutter; empty on a shelf. */
  gutter: string
  author: string
  authorFg: string
  preview: string | null
  /** `+2` for the replies the fold hides; null without any. */
  replies: string | null
  unseen: boolean
  /** A folded agent thread's state, at the right edge after how many messages it holds; null on every other row. */
  status: Segment[] | null
}

/**
 * A comment: its author row, then what it says. A thread has no row of its
 * own: its first comment's author row says the line in the file's gutter,
 * and every comment of the file starts in the column past it.
 */
export interface ThreadCommentModel {
  key: string
  /** The blank row over the comment: none only over the first of a stack. */
  gap: 0 | 1
  /**
   * The comment is a reply: the blank row over it is inside its thread, so
   * it belongs to the comment's own rows rather than standing over them.
   */
  reply: boolean
  /** The blank row is inside a thread marked whole, and takes its shade. */
  gapMarked: boolean
  caret: string
  caretFg: string
  /** The thread's line on its first comment, blank on a reply; as wide as the file's gutter either way. */
  gutter: string
  author: string
  authorFg: string
  /**
   * The row that says who and when. An agent message by the author of the
   * one before has none (`authorRowShown`): its caret and gutter lead its
   * text's first row instead.
   */
  authorRow: boolean
  /** What is out of the ordinary about the comment or its thread, in words, each in the colour of what it says. */
  notes: Segment[]
  time: string
  /** It arrived since the reader's last visit (spec 069). */
  unseen: boolean
  highlighted: boolean
  /** Its thread is not the one being written in. */
  dim: boolean
  /** Where its text starts: past the caret's cells and the gutter. */
  bodyIndent: number
  bodyText: string
  images: CommentImage[]
  reactions: ReactionSummary[] | null
  /** opencode's 👀 ✅ ❌ on an agent message, drawn after the reviewer's as pills of no one's in particular. */
  agentReactions?: string[]
}

export interface ThreadModel {
  key: string
  /** Set on the first item of a file's group. */
  file: FileHeaderModel | null
  /** The one row of a folded thread or a shelf; null on an open thread, whose comments are its rows. */
  row: ThreadRowModel | null
  /** Empty while the thread is folded. */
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
  /**
   * `quote` is the last comment of the thread a reply answers, on a row
   * under the label. Both name an author in that author's colour.
   */
  composer: { mode: "compose" | "edit"; label: Segment[]; quote: Segment[] | null } | null
  picker: ThreadPanelPicker
  /** Null while composing: the composer's keys would not fit the panel's width. The agent panel has none while it lacks focus. */
  hints: Hint[] | null
}

export function threadPanelModel(input: ThreadPanelInput & { now: number }): ThreadPanelModel {
  const { comments, mode } = input
  const grouped = input.scopeFilename === null
  const textWidth = threadTextWidth(input.width)
  const { displayOrder, window, gutter } = windowThreads(
    comments,
    { toggledThreadIds: input.expandedThreadIds, openShelves: input.openShelves },
    input.highlightedIndex,
    input.expanded,
    { textWidth, viewportRows: input.viewportRows, grouped, ...(input.agent ? { keepAuthorRow: keepsAuthorRow(input) } : {}) }
  )
  const highlighted = displayOrder[input.highlightedIndex]
  const isComposing = mode === "compose" || mode === "edit"
  const all = groupIntoThreads(comments)
  const writing = writingIn(input)
  const leads = threadLeads(window.items.map(stackItem), grouped)
  const threads = window.items.map((item, i) => {
    const lead = leads[i]!
    const file = lead.file ? fileHeader(stackItem(item).filename, all, lead, textWidth, input.agent !== undefined) : null
    const led = { file, gap: lead.gap, textWidth, gutter }
    // While a thread is written in, the mark is on what is written, not on where the highlight was left.
    const highlightedId = writing ? undefined : highlighted?.id
    return item.kind === "shelf"
      ? shelfModel(item, input, highlightedId, led)
      : threadModel(item, input, highlightedId, led, writing)
  })

  return {
    header: {
      label: input.scopeFilename ? basename(input.scopeFilename) : input.agent ? "agent threads" : "all files",
      filterText: input.filter ? input.filter : null,
      filterInput: input.filterInput,
      note: headerNote(input),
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
    emptyText: input.agent
      ? "No agent threads yet."
      : input.openOnly && input.openOnly.hidden > 0
        ? "No open threads · H shows all"
        : "No comments in this file yet.",
    composer: isComposing
      ? {
          mode: mode === "edit" ? "edit" : "compose",
          label: composerLabel(input, highlighted),
          quote: input.replyTarget && mode === "compose" ? replyQuote(input.replyTarget.last, input.viewer) : null,
        }
      : null,
    picker: isComposing ? fitPicker(threadPanelPicker(input), input.pickerRoom) : null,
    hints: isComposing ? null : input.agent ? agentPanelHints(input, highlighted) : threadPanelHints(input, highlighted),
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

/** How many of the stack's children an item takes: its file's header, its one row or its comments. */
export function threadRowCount(thread: ThreadModel): number {
  return (thread.file ? 1 : 0) + (thread.row ? 1 : 0) + thread.comments.length
}

function fileHeader(filename: string, threads: readonly Thread[], lead: ThreadLead, textWidth: number, agent: boolean): FileHeaderModel {
  const ofFile = threads.filter((thread) => thread.filename === filename)
  // The conversation is on no file (spec 119), and its entries are not threads to resolve.
  if (filename === "" && !agent) {
    return { gap: lead.fileGap, dir: "", name: "PR conversation", counts: [{ text: String(ofFile.length), fg: COUNT_FG }] }
  }
  const resolved = ofFile.filter((thread) => thread.resolved).length
  const open = ofFile.length - resolved
  // The agent panel counts its threads once, in its header.
  const counts: Segment[] = agent ? [] : [
    ...(open > 0 ? [{ text: `${open} open`, fg: COUNT_FG }] : []),
    ...(open > 0 && resolved > 0 ? [{ text: " · ", fg: theme.overlay0 }] : []),
    ...(resolved > 0 ? [{ text: `${resolved} ✓`, fg: DONE_FG }] : []),
  ]
  // An agent thread on no file is about the PR as a whole (spec 121).
  const name = filename === "" ? "PR" : basename(filename)
  return {
    gap: lead.fileGap,
    dir: fitDir(filename.slice(0, filename.length - name.length), textWidth - Bun.stringWidth(name) - Bun.stringWidth(textOf(counts)) - 2),
    name,
    counts,
  }
}

/** What a file's header counts as still open: a step under the file's name, a step over the age of a comment. */
const COUNT_FG = theme.subtext0
/** Resolved, approved: done. */
const DONE_FG = theme.green

/** What a run of segments reads as. */
export function textOf(segments: readonly Segment[]): string {
  return segments.map((segment) => segment.text).join("")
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
 * The thread the composer is written in, while it is open on one: the
 * thread a reply answers or an edited comment sits in, which keeps its
 * shades while the rest of the panel is dimmed. A new comment is written
 * in no thread, so it dims none and the list stays as it was.
 */
interface Writing {
  rootId: string
  /** The thread is being answered, so it is the thread that is marked, not one comment of it. */
  replying: boolean
}

function writingIn(input: ThreadPanelInput): Writing | null {
  if (input.mode === "compose") return input.replyTarget ? { rootId: input.replyTarget.root.id, replying: true } : null
  const edited = input.mode === "edit" && input.editingId ? threadRootId(input.comments, input.editingId) : null
  return edited === null ? null : { rootId: edited, replying: false }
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
    row: {
      shelf: `${shelf.threads.length} resolved`,
      gap: lead.gap,
      // The caret's cells say the fold; the row's shade says the highlight.
      caret: flashLabel !== undefined ? flashLabelCell(flashLabel) : shelf.open ? "▾ " : "▸ ",
      caretFg: caretFg(flashLabel, highlighted),
      highlighted,
      dim: writingIn(input) !== null,
      muted: true,
      gutter: "",
      author: "",
      authorFg: theme.overlay0,
      preview: null,
      replies: null,
      status: null,
      unseen: shelf.threads.some((thread) => thread.comments.some((comment) => input.unseenIds.has(comment.id))),
    },
    comments: [],
  }
}

function threadModel(
  { thread, collapsed }: Extract<PanelItem, { kind: "thread" }>,
  input: ThreadPanelInput & { now: number },
  highlightedId: string | undefined,
  lead: { file: FileHeaderModel | null; gap: 0 | 1; textWidth: number; gutter: number },
  writing: Writing | null
): ThreadModel {
  const root = thread.comments[0]!
  const written = writing !== null && writing.rootId === root.id
  const replying = written && writing.replying
  const dim = writing !== null && !written
  const gutter = (onNoLine(root) ? "" : lineLabel(root)).padEnd(lead.gutter)
  if (!collapsed) {
    const keep = input.agent ? keepsAuthorRow(input) : undefined
    const authorRows = thread.comments.map((comment, i) => authorRowShown(comment, thread.comments[i - 1], keep))
    const times = input.agent ? agentTimes(thread, authorRows, input.now) : thread.comments.map((comment) => formatTimeAgo(comment.createdAt, input.now))
    return {
      key: root.id,
      file: lead.file,
      row: null,
      comments: thread.comments.map((comment, i) =>
        commentModel(comment, input, {
          authorRow: authorRows[i]!,
          time: times[i]!,
          gap: i === 0 ? lead.gap : 1,
          reply: i > 0,
          gapMarked: replying && i > 0,
          gutter: i === 0 ? gutter : "".padEnd(lead.gutter),
          // A reply goes to the thread, whichever of its comments `r` was pressed on, so the whole thread is marked.
          highlighted: replying || comment.id === (written && input.mode === "edit" ? input.editingId : highlightedId),
          caret: replying ? i === 0 : undefined,
          dim,
          thread,
          status: agentStatusOf(comment, input),
        })
      ),
    }
  }
  const highlighted = replying || root.id === highlightedId
  const flashLabel = input.flashLabels.get(root.id)
  const agent = input.agent !== undefined
  // Folded, an agent thread says where it got to rather than how it started: its latest message.
  const messages = agent ? thread.comments.filter((comment) => !isPendingRow(comment.id)) : thread.comments
  const shown = agent ? (messages[messages.length - 1] ?? root) : root
  const author = agent ? "" : authorName(root, input.viewer)
  const replies = agent ? null : thread.comments.length > 1 ? `+${thread.comments.length - 1}` : null
  const unseen = thread.comments.some((comment) => input.unseenIds.has(comment.id))
  // Folded, a hidden thread still says why it sits on the shelf without being resolved.
  const status = agent ? foldedAgentStatus(thread, input) : thread.hidden ? hiddenNote(thread.hidden) : null
  const statusSegments = status ? [{ text: "  ", fg: theme.overlay1 }, ...status] : null
  // With no author between them, the gap before the preview is the one past the gutter's label.
  const rowGutter = agent ? (onNoLine(root) ? "PR" : lineLabel(root)).padEnd(Math.max(0, lead.gutter - GUTTER_GAP)) : gutter
  // The row's cells around the preview: the caret, the gutter and who, and at the right edge how many, the agent's state and the unseen mark.
  const taken =
    CARET_WIDTH +
    Bun.stringWidth(rowGutter) +
    Bun.stringWidth(author) +
    (statusSegments ? Bun.stringWidth(textOf(statusSegments)) : 0) +
    2 +
    (replies ? 1 + Bun.stringWidth(replies) : 0) +
    (unseen ? 2 : 0)
  return {
    key: root.id,
    file: lead.file,
    row: {
      shelf: null,
      gap: lead.gap,
      caret: caretContent(flashLabel, highlighted),
      caretFg: caretFg(flashLabel, highlighted),
      highlighted,
      dim,
      muted: thread.resolved || thread.lost === true,
      gutter: rowGutter,
      author,
      authorFg: authorColour(root.author, input.viewer),
      preview: fitText(previewOf(shown), lead.textWidth - taken),
      replies,
      unseen,
      status: statusSegments,
    },
    comments: [],
  }
}

/**
 * Where a folded agent thread's agent is, at the row's right edge: the
 * spinner and who has it while one is on it, `✗ failed` when a run failed,
 * `✓ resolved` on the shelf. A thread at rest says nothing: that is what
 * most of them are.
 */
function foldedAgentStatus(thread: Thread, input: ThreadPanelInput & { now: number }): Segment[] | null {
  const agent = foldedAgentState(thread, input)
  // Where its line went is said folded too: a lost thread is folded from the start.
  const placed = placementNote(thread.comments[0]!)
  if (placed.length === 0) return agent
  return agent ? [...placed, { text: "  ", fg: theme.overlay1 }, ...agent] : placed
}

function foldedAgentState(thread: Thread, input: ThreadPanelInput & { now: number }): Segment[] | null {
  if (thread.resolved) return [{ text: "✓ resolved", fg: theme.overlay0 }]
  // opencode's state may sit on its own last message rather than a pending row (adapter.ts).
  const pending = thread.comments.findLast((comment) => {
    const status = agentStatusOf(comment, input)
    return status !== null && (isPendingRow(comment.id) || status.state !== "done")
  })
  const status = pending ? agentStatusOf(pending, input)! : null
  const state = status?.state ?? null
  if (state === "failed") return [{ text: `${STATUS_SIGN.failed} ${stoppedByReader(status!) ? STOPPED : "failed"}`, fg: STATUS_FG.failed }]
  if (state === "asking") return [{ text: ASKING, fg: STATUS_FG.asking }]
  if (pending && state && state !== "idle" && state !== "done") {
    return [{ text: `${spinnerFrame(input.now)} ${pending.author} ${state}`, fg: STATUS_FG[state] }]
  }
  return null
}

function agentStatusOf(comment: Comment, input: ThreadPanelInput): AgentThreadStatus | null {
  return input.agent?.statuses.get(comment.id) ?? null
}

/** A message whose row carries an agent's state keeps its author row (`authorRowShown`). */
function keepsAuthorRow(input: ThreadPanelInput): (comment: Comment) => boolean {
  return (comment) => {
    const status = agentStatusOf(comment, input)
    return status !== null && status.state !== "idle"
  }
}

/**
 * An agent thread's times: one, how long ago its last message came, said
 * on the author row of the run that message is in. A pending row is no
 * message and has no time.
 */
function agentTimes(thread: Thread, authorRows: readonly boolean[], now: number): string[] {
  const times = thread.comments.map(() => "")
  const last = thread.comments.findLastIndex((comment) => !isPendingRow(comment.id))
  if (last < 0) return times
  const holder = authorRows.lastIndexOf(true, last)
  times[holder] = formatTimeAgo(thread.comments[last]!.createdAt, now)
  return times
}

/** The braille spinner a working subagent turns, one frame per tenth of a second of the pass's clock. */
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const

function spinnerFrame(now: number): string {
  return SPINNER_FRAMES[Math.floor(now / 100) % SPINNER_FRAMES.length]!
}

/** Queued waits as pending does, in yellow; an agent at work turns in sapphire; done is green, failed red. */
const STATUS_FG: Record<Exclude<AgentThreadStatus["state"], "idle">, string> = {
  queued: theme.yellow,
  working: theme.sapphire,
  thinking: theme.sapphire,
  answering: theme.sapphire,
  asking: theme.yellow,
  done: DONE_FG,
  failed: theme.red,
}

const STATUS_SIGN: Record<"done" | "failed", string> = { done: "✓", failed: "✗" }

/** opencode asked about the edits handed to it: the turn is the reviewer's, so nothing turns. */
const ASKING = "? waiting on you"

const stoppedByReader = (status: AgentThreadStatus) => status.state === "failed" && status.summary === STOPPED

/**
 * An agent's state as a chip (spec 121), the spinner turning while it is
 * on the way, queued too, with what opencode touched once it is done:
 * `✓ done · edited 3 files`.
 */
export function statusChip(status: AgentThreadStatus, now: number): Segment[] {
  if (status.state === "idle") return []
  if (status.state === "asking") return [{ text: ASKING, fg: STATUS_FG.asking }]
  const state = status.state
  const sign = state === "done" || state === "failed" ? STATUS_SIGN[state] : spinnerFrame(now)
  // Stopped is the reader's own doing, not a failure: said as such, with nothing after it.
  if (stoppedByReader(status)) return [{ text: `${sign} ${STOPPED}`, fg: STATUS_FG.failed }]
  const chip: Segment[] = [{ text: `${sign} ${state}`, fg: STATUS_FG[state] }]
  return status.summary ? [...chip, { text: ` · ${status.summary}`, fg: theme.overlay1 }] : chip
}

/**
 * The agent panel's keys, only while it has focus and only the four that
 * act on threads; the rest are the human panel's and listed in g?.
 */
function agentPanelHints(input: ThreadPanelInput, highlighted: Comment | undefined): Hint[] | null {
  if (!input.focused) return null
  // `n` starts a thread on the PR: a thread on a line is started from the diff.
  if (highlighted?.shelf) return fitPanelHints([["n", "new"], ["za", input.openShelves.has(highlighted.filename) ? "close" : "open"]], input.width)
  if (!highlighted) return fitPanelHints([["n", "new"]], input.width)
  const resolved = highlighted.isThreadResolved === true
  return fitPanelHints([["n", "new"], ["r", "reply"], ["x", resolved ? "reopen" : "resolve"], ["za", "fold"]], input.width)
}

/** Who wrote a comment, as the panel says it: the login bare, and `you` for one written here. */
/** The viewer's comments are `you` whether written here or synced under their login, so one person reads as one. */
function authorName(comment: Comment, viewer: string | null): string {
  return isViewer(comment.author, viewer) ? "you" : (comment.author ?? "").replace(/^@/, "")
}

/**
 * What is out of the ordinary about a comment, in words rather than signs
 * to be learnt: what kind of conversation entry it is, that its thread is
 * resolved or outdated (said once, on the thread's first comment), that
 * GitHub does not have it yet, that it is edited or being edited.
 */
function notesOn(comment: Comment, thread: Thread, editing: boolean, status: Segment[] | null): Segment[] {
  const first = comment.id === thread.comments[0]!.id
  const quiet = theme.overlay1
  const notes: Segment[][] = [
    status ?? [],
    comment.conversation?.kind === "review" ? [{ text: conversationLabel(comment.conversation), fg: REVIEW_FG[comment.conversation.state] }] : [],
    first && thread.resolved && (!thread.hidden || comment.isThreadResolved === true) ? [{ text: "✓", fg: DONE_FG }, { text: " resolved", fg: quiet }] : [],
    first && thread.hidden ? hiddenNote(thread.hidden) : [],
    // Outdated asks for care, as a file changed since it was viewed does, in the same peach.
    first && thread.outdated ? [{ text: "⊘ outdated", fg: theme.peach }] : [],
    first ? placementNote(comment) : [],
    // Not on GitHub yet: pending, in the colour riff says pending in. An agent thread never goes there.
    comment.status === "synced" || comment.kind === "agent" ? [] : [{ text: `◌ ${comment.status}`, fg: theme.yellow }],
    comment.localEdit !== undefined ? [{ text: "edited", fg: quiet }] : [],
    editing ? [{ text: "editing", fg: quiet }] : [],
  ]
  // Two spaces part one note from the next, and the first from the author.
  return notes.filter((note) => note.length > 0).flatMap((note) => [{ text: "  ", fg: quiet }, ...note])
}

/** Why GitHub hid the thread, as its web says it, quiet as resolved is: the thread is as settled. */
function hiddenNote(reason: string): Segment[] {
  return [{ text: reason === "hidden" ? "hidden" : `hidden: ${reason}`, fg: theme.overlay1 }]
}

/**
 * An agent thread's line the file has moved (`moved :42 → :45`), replaced
 * (`changed :42 → :42-44`, or `changed :42` where the new lines are where
 * the old were) or no longer has, in outdated's peach.
 */
function placementNote(root: Comment): Segment[] {
  const placement = root.agentPlacement
  if (!placement) return []
  if (placement.kind === "lost") return [{ text: "⊘ lost", fg: theme.peach }]
  const from = lineLabel({ ...root, line: placement.fromLine, startLine: placement.fromStartLine })
  const to = lineLabel(root)
  if (placement.kind === "changed" && from === to) return [{ text: `changed ${from}`, fg: theme.peach }]
  return [{ text: `${placement.kind} ${from} → ${to}`, fg: theme.peach }]
}

/** A review's verdict: approval is done, a request for changes is the one thing here that is red. */
const REVIEW_FG: Record<Extract<ConversationRef, { kind: "review" }>["state"], string> = {
  APPROVED: DONE_FG,
  CHANGES_REQUESTED: theme.red,
  COMMENTED: theme.overlay1,
  DISMISSED: theme.overlay1,
}

function commentModel(
  comment: Comment,
  input: ThreadPanelInput & { now: number },
  row: {
    gap: 0 | 1
    reply: boolean
    gapMarked: boolean
    gutter: string
    highlighted: boolean
    /** Whether the row carries the caret, where that is not simply the highlighted one: a thread marked whole has it once. */
    caret: boolean | undefined
    dim: boolean
    thread: Thread
    /** Where the agent is, on the row it answers in. */
    status: AgentThreadStatus | null
    authorRow: boolean
    time: string
  }
): ThreadCommentModel {
  const label = input.flashLabels.get(comment.id)
  const body = extractCommentImages(comment.localEdit ?? comment.body)
  const caret = row.caret ?? row.highlighted
  return {
    key: comment.id,
    gap: row.gap,
    reply: row.reply,
    gapMarked: row.gapMarked,
    caret: caretContent(label, caret),
    caretFg: caretFg(label, caret),
    gutter: row.gutter,
    author: authorName(comment, input.viewer),
    authorFg: authorColour(comment.author, input.viewer),
    notes: notesOn(comment, row.thread, comment.id === input.editingId, row.status && statusChip(row.status, input.now)),
    authorRow: row.authorRow,
    time: row.time,
    unseen: input.unseenIds.has(comment.id),
    highlighted: row.highlighted,
    dim: row.dim,
    bodyIndent: textIndent(row.gutter.length),
    bodyText: suggestionsInFileLanguage(body.text, comment.filename),
    images: body.images,
    // Copies: the island's store reconciles into the reactions it holds, and
    // those would otherwise be the state's own, shared with the state before.
    reactions:
      comment.reactions !== undefined && comment.reactions.length > 0
        ? comment.reactions.map((reaction) => ({ ...reaction }))
        : null,
    ...(comment.agentReactions?.length ? { agentReactions: [...comment.agentReactions] } : {}),
  }
}

/** The colour the composer says what it is writing in. */
const LABEL_FG = theme.blue

function composerLabel(input: ThreadPanelInput, highlighted: Comment | undefined): Segment[] {
  const { mode, note, replyTarget, line, composeFilename } = input
  const plain = (text: string): Segment[] => [{ text, fg: LABEL_FG }]
  if (input.conversation) return plain(mode === "edit" ? "Editing PR comment" : "Reply to the conversation")
  const composeFile = basename(composeFilename)
  const onALineWithAThread =
    highlighted !== undefined && highlighted.line === line && highlighted.filename === composeFilename
  if (mode === "edit") return plain("Editing comment")
  if (input.agent && !replyTarget) {
    if (!composeFilename) return plain("New agent thread on the PR")
    const start = input.agent.startLine
    return plain(`New agent thread @ ${composeFile}:${start !== undefined && start < line ? `${start}-${line}` : line}`)
  }
  // A note says so before anything is typed. Finding out at publish time
  // that a comment can never be published is finding out too late.
  if (note) return plain(`Note @ ${composeFile}:${line} — local only, never published`)
  if (replyTarget) {
    // Whose thread it is in that author's colour: the same one their comments in the thread above are named in.
    return [
      { text: "↳ ", fg: LABEL_FG },
      { text: threadOwner(replyTarget.root, input.viewer), fg: authorColour(replyTarget.root.author, input.viewer) },
      { text: ` thread · ${basename(replyTarget.root.filename)}${lineLabel(replyTarget.root)}`, fg: LABEL_FG },
    ]
  }
  return plain(onALineWithAThread ? `New thread @ ${composeFile}:${line}` : `New comment @ ${composeFile}:${line}`)
}

/** Whose thread a reply answers, by who started it: `alice's`, or `your` for one written here. */
function threadOwner(root: Comment, viewer: string | null): string {
  return isViewer(root.author, viewer) ? "your" : `${authorName(root, viewer)}'s`
}

/** The comment a reply follows, as one line: who, and the first thing they said. */
function replyQuote(last: Comment, viewer: string | null): Segment[] {
  return [
    { text: "> ", fg: theme.overlay1 },
    { text: authorName(last, viewer), fg: authorColour(last.author, viewer) },
    { text: `: ${previewOf(last)}`, fg: theme.overlay1 },
  ]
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

/** Longest a linked session's title runs in the header before it is cut. */
export const SESSION_TITLE_MAX = 24

function headerNote(input: ThreadPanelInput): string | null {
  const session = input.agent?.session
  const notes = [
    input.openOnly ? `open only · ${input.openOnly.hidden} hidden` : null,
    session ? `oc: ${session.length > SESSION_TITLE_MAX ? `${session.slice(0, SESSION_TITLE_MAX - 1)}…` : session}` : null,
  ].filter((note): note is string => note !== null)
  return notes.length > 0 ? notes.join(" · ") : null
}
