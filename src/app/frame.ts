import { createSignal, type Accessor } from "solid-js"
import type { AppState } from "../state"
import type { VimCursorState } from "../vim-diff/types"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import type { SearchState } from "../vim-diff/search-state"
import type { FlashState } from "../vim-diff/flash-state"
import type { ColumnStatus } from "./column-status"
import type { SelectionStatus } from "./selection-status"
import type { ConfirmDialogModel } from "../components/confirm-dialog-model"
import type { SessionPickerModel } from "../components/session-picker-model"
import type { ReviewPreviewSnapshot } from "../features/review-preview/state"
import type { PendingReview } from "../providers/github/types"
import type { ToastType } from "../components/notification-model"
import type { FilePickerSnapshot } from "../features/file-picker/state"
import type { CommentsPickerSnapshot } from "../features/comments-picker/state"
import type { OccurrencePickerSnapshot } from "../features/occurrence-picker/state"
import type { MarksPickerSnapshot } from "../features/marks/picker-state"
import type { Mark } from "../features/marks/types"
import type { FeedState } from "../features/feed/types"
import type { VisitWatermark } from "../utils/visit"
import type { CommitPickerSnapshot } from "../features/commit-picker/state"
import type { ActionMenuSnapshot } from "../features/action-menu/state"
import type { LinePeekSnapshot } from "../features/line-peek/state"
import type { BlamePeekSnapshot } from "../features/blame/peek-state"
import type { ActionFocus } from "../actions/types"
import type { EmojiPickerState, MentionPickerState, SymbolPickerState } from "../features/inline-comment-overlay/composer-pickers-state"
import type { AgentThread } from "../features/agent-threads/types"
import type { AgentComposing } from "../features/agent-threads/state"
import type { EditsSnapshot } from "../features/edits/state"
import type { SyncPreviewSnapshot } from "../features/sync-preview/state"

/** The agent panel's state, read off its factory (spec 121). */
export interface AgentThreadsSnapshot {
  open: boolean
  threads: readonly AgentThread[]
  highlightedIndex: number
  /** What its composer writes, null while closed; with what the textarea holds, which sizes it. */
  composing?: AgentComposing | null
  composerText?: string
  /** Whether cardo named a session, which is what offers `/opencode`. */
  linked?: boolean
  /** What the header calls the linked session: its title, or its id until the title is known. */
  linkedName?: string | null
  /** The leading `/` being typed in the composer. */
  slash?: MentionPickerState | null
  /** riff's answers streaming in, by thread id. */
  streaming?: ReadonlyMap<string, string>
  /** The files whose shelf of resolved threads is open. */
  openShelves?: ReadonlySet<string>
  /** The threads flipped away from their default fold. */
  toggledThreads?: ReadonlySet<string>
  /** H: the open threads alone. */
  openOnly?: boolean
  /** `/`: what the threads are narrowed to, and whether it is being typed. */
  filter?: string
  filterInput?: boolean
}

/**
 * What one render pass reads, published as a whole so views can derive
 * their own models from it. It bridges riff's plain-value state to Solid
 * until that state has accessors of its own (spec 100, M6), and it carries
 * a snapshot of the state that already lives in feature factories too, so
 * every island keeps following one frame until each reads its factory
 * itself (ADR-003).
 */
export interface Frame {
  state: AppState
  vimState: VimCursorState
  mapping: DiffLineMapping
  searchState: SearchState
  flashState: FlashState
  cachedCurrentUser: string | null
  width: number
  height: number
  /** The pass's clock, so every age drawn in one pass is measured from the same instant. */
  now: number
  /**
   * The status bar's readout of the diff. It is read off the views once the
   * pass has drawn them, since only their layout knows the columns and the
   * rows a selection spans; no function of the state alone can compute it.
   */
  diff: { columnInfo: ColumnStatus; selectionInfo: SelectionStatus }
  /** Whether the chat column is open, read off its factory, for the diff's layout and the column. */
  chatOpen: boolean
  /** Whether Ctrl-e has widened the chat column, read off its factory, which every width beside the chat depends on. */
  chatExpanded: boolean
  /** The help overlay's state, read off its factory as the frame was published. */
  help: { open: boolean; scroll: number }
  /** The confirm dialog's question, read off its factory; its answers stay there, where the keys reach them. */
  confirmDialog: ConfirmDialogModel | null
  /** The opencode session picker (spec 121), or null while it is closed; absent where riff never asks. */
  sessionPicker?: SessionPickerModel | null
  /** The sync preview's state, read off its factory, or null while it is closed. */
  syncPreview: SyncPreviewSnapshot | null
  /** Submit Review's state, read off its factory, or null while it is closed. */
  reviewPreview: ReviewPreviewSnapshot | null
  /** GitHub's pending review, read off its factory, for Submit Review's banner; null when there is none. */
  pendingReview: PendingReview | null
  /** The toast, read off its factory, or null while none shows. */
  toast: { message: string; type: ToastType } | null
  /** When riff last confirmed the review current (ISO), read off its factory, for the header. */
  lastRefreshedAt: string
  /** The PR overview's comment prompt, read off its factory. */
  prCommentInput: { open: boolean; text: string; loading: boolean; error: string | null }
  /** The PR overview's filter, read off its factory. */
  prInfoFilter: { filter: string; filterInput: boolean }
  /** The file picker's state, read off its factory, or null while it is closed. */
  filePicker: FilePickerSnapshot | null
  /** The comments picker's state, read off its factory, or null while it is closed. */
  commentsPicker: CommentsPickerSnapshot | null
  /** The occurrence picker's state, read off its factory, or null while it is closed. */
  occurrencePicker: OccurrencePickerSnapshot | null
  /** The marks picker's state, read off its factory, or null while it is closed. */
  marksPicker: MarksPickerSnapshot | null
  /** The global marks, read off their factory, for the marks picker's rows. */
  marks: readonly Mark[]
  /** The activity feed's row, filters and stream, read off its factory. */
  feed: FeedState
  /** The last visit's watermark, read off its factory, for the unseen markers; null when there is none. */
  visit: VisitWatermark | null
  /** The commit picker's state, read off its factory, or null while it is closed. */
  commitPicker: CommitPickerSnapshot | null
  /** The command palette's state, read off its factory, or null while it is closed. */
  actionMenu: ActionMenuSnapshot | null
  /** What has focus that the palette's actions ask about, read as the frame was published. */
  actionFocus: ActionFocus
  /** The line peek's side and scroll, read off its factory, or null while it is closed. */
  linePeek: LinePeekSnapshot | null
  /** The blame peek's line and answer, read off its factory, or null while it is closed. */
  blamePeek: BlamePeekSnapshot | null
  /** The @mention pool and the query being searched on GitHub, read off their factory. */
  mentions: { pool: readonly string[]; searching: string | null }
  /** The comment composer's kept drafts, read off their factory (spec 061). */
  commentDrafts: ReadonlyMap<string, string>
  /** What the comment composer's textarea holds while it is open, read off it, for the rows the composer takes from the thread window. */
  composerText: string
  /** The comment composer's @mention and :emoji pickers, read off their factory, each null while it is closed. */
  composerPickers: { mention: MentionPickerState | null; emoji: EmojiPickerState | null; symbol: SymbolPickerState | null }
  /** The comment whose stored hunk the thread panel's code peek shows (spec 060), read off its factory, or null. */
  codePeekId: string | null
  /** Each keymap command's `keys`, the palette's hints; empty until the keys are built. */
  commandKeys: ReadonlyMap<string, string>
  /** The PR's agent threads and their panel, read off their factory; null outside a PR (spec 121). */
  agentThreads: AgentThreadsSnapshot | null
  /** The review's edits made from riff and their counts, read off their factory (spec 122); absent where nothing loads them. */
  edits?: EditsSnapshot | null
}

/** The pickers read off their factories, each null while it is closed. */
export type PickerSnapshots = Pick<Frame, "filePicker" | "commentsPicker" | "occurrencePicker" | "marksPicker" | "commitPicker" | "actionMenu">

/** What decides which prompt is typing: the pickers, and the feed, whose filter prompt is one of them. */
export type PromptSnapshots = PickerSnapshots & Pick<Frame, "feed"> & Partial<Pick<Frame, "agentThreads">>

// The last frame each followed accessor's followers finished drawing.
const drawn = new WeakMap<Accessor<Frame | null>, Frame | null>()

/** Called by a follower once every island has drawn `current`. */
export function markDrawn(frame: Accessor<Frame | null>, current: Frame | null): void {
  drawn.set(frame, current)
}

/** Called once nothing follows `frame` any more, so publishing to it is never checked. */
export function unmarkDrawn(frame: Accessor<Frame | null>): void {
  drawn.delete(frame)
}

export function createFrame(): { frame: Accessor<Frame | null>; publish(next: Frame): void } {
  // Never equal: a pass republishes even when nothing it holds is new, as each
  // pass pushed every model before.
  const [frame, setFrame] = createSignal<Frame | null>(null, { equals: false })
  return {
    frame,
    publish(next) {
      setFrame(() => next)
      // The composer and the prompts focus their fields here, as the first
      // followers, and the frame pass expects them to have done so and every
      // island to have drawn by the time this returns, which a batch or an
      // effect would defer. Checked in tests only, where it costs nothing to
      // be loud.
      if (process.env.NODE_ENV === "test" && drawn.has(frame) && drawn.get(frame) !== next) {
        throw new Error("render() ran inside a Solid batch or update, so the frame islands would draw after it returns")
      }
    },
  }
}
