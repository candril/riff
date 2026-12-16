import { TextRenderable } from "@opentui/core"
import type { CliRenderer } from "@opentui/core"
import { keepAlive } from "../utils/renderables"
import type { FeedIsland } from "./feed"
import type { SplitDiff } from "./split-diff"
import type { UnifiedDiff } from "./unified-diff"
import type { PRInfoPanelClass } from "../components"
import { colors } from "../theme"
import { getInlineCommentOverlayComments, type AppState } from "../state"
import type { VimCursorState } from "../vim-diff/types"
import type { ReactionTarget } from "../types"
import type { FileParses } from "../vim-diff/file-parses"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import type { SearchState } from "../vim-diff/search-state"
import type { FlashState } from "../vim-diff/flash-state"
import { splitOn as isSplitOn } from "./column-status"
import { commentsSeenOnScreen } from "./comments-seen"
import { createDiffPass } from "./diff-pass"
import { viewSlotOf, type ViewSlot } from "./view-slot"
import { diffCursorShown } from "./diff-focus"
import { promptOpenIn } from "./open-prompt"
import type { AppShell } from "./shell"
import type { Frame } from "./frame"
import { confirmDialogModel } from "../components/confirm-dialog-model"
import { sessionPickerModel } from "../components/session-picker-model"
import type { SessionPickerState } from "../features/agent-threads/session-picker-state"
import type { HelpState } from "../features/help/state"
import type { ConfirmState } from "../features/confirm/state"
import type { SyncPreviewState } from "../features/sync-preview/state"
import type { ReviewPreviewState } from "../features/review-preview/state"
import type { FilePickerState } from "../features/file-picker/state"
import type { CommentsPickerState } from "../features/comments-picker/state"
import type { OccurrencePickerState } from "../features/occurrence-picker/state"
import type { MarksPickerState } from "../features/marks/picker-state"
import type { GlobalMarksState } from "../features/marks/state"
import type { ActivityFeedState } from "../features/feed/state"
import type { VisitState } from "../features/visit/state"
import type { PendingReviewState } from "../features/review-preview/pending-state"
import type { ToastState } from "../features/toast/state"
import type { LastRefreshState } from "../features/refresh/last-refresh-state"
import type { FileContentState } from "../features/file-content/state"
import type { PrCommentInputState } from "../features/pr-info-panel/comment-input-state"
import type { PrInfoFilterState } from "../features/pr-info-panel/filter-state"
import type { CommitPickerState } from "../features/commit-picker/state"
import type { ActionMenuState } from "../features/action-menu/state"
import type { LinePeekState } from "../features/line-peek/state"
import type { BlamePeekState } from "../features/blame/peek-state"
import type { BlameColumnsState } from "../features/blame/column-state"
import type { MentionsState } from "../features/mentions/state"
import type { CommentDraftsState } from "../features/inline-comment-overlay/drafts-state"
import type { ComposerHandle } from "./island-composer"
import type { ComposerPickersState } from "../features/inline-comment-overlay/composer-pickers-state"
import type { CodePeekState } from "../features/inline-comment-overlay/code-peek-state"
import type { ChatColumnState } from "../features/chat/column-state"
import type { AgentThreadsState } from "../features/agent-threads/state"
import { pendingEditCount, type EditsState } from "../features/edits/state"

export interface FramePassContext {
  // Mutable state accessors
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  getVimState: () => VimCursorState
  getLineMapping: () => DiffLineMapping
  getSearchState: () => SearchState
  getFlashState: () => FlashState
  getCachedCurrentUser: () => string | null
  /** Returns the persistent PRInfoPanel instance (PR mode only; null in local mode). */
  getPrInfoPanel: () => PRInfoPanelClass | null
  // UI panels
  renderer: CliRenderer
  shell: AppShell
  feed: FeedIsland
  split: SplitDiff
  unified: UnifiedDiff
  /** The files' own text and their parses, which both diff views colour rows from. */
  parses: FileParses
  fileContent: Pick<FileContentState, "contents">
  help: HelpState
  confirm: ConfirmState
  /** Which opencode session `/opencode` goes to (spec 121); absent where riff never asks. */
  sessionPicker?: Pick<SessionPickerState, "snapshot">
  syncPreview: SyncPreviewState
  reviewPreview: ReviewPreviewState
  pendingReview: Pick<PendingReviewState, "review">
  toast: Pick<ToastState, "current">
  lastRefresh: Pick<LastRefreshState, "at">
  prCommentInput: Pick<PrCommentInputState, "current">
  prInfoFilter: Pick<PrInfoFilterState, "filter" | "filterInput">
  filePicker: FilePickerState
  commentsPicker: CommentsPickerState
  occurrencePicker: OccurrencePickerState
  marksPicker: MarksPickerState
  commitPicker: CommitPickerState
  actionMenu: ActionMenuState
  linePeek: LinePeekState
  blamePeek: BlamePeekState
  blameColumns: Pick<BlameColumnsState, "columns">
  marks: Pick<GlobalMarksState, "marks">
  activityFeed: Pick<ActivityFeedState, "snapshot">
  visit: Pick<VisitState, "watermark" | "markSeen">
  mentions: Pick<MentionsState, "pool" | "searching">
  commentDrafts: Pick<CommentDraftsState, "drafts">
  composer: Pick<ComposerHandle, "value">
  composerPickers: Pick<ComposerPickersState, "mention" | "emoji" | "symbol">
  codePeek: Pick<CodePeekState, "id" | "close">
  chatColumn: Pick<ChatColumnState, "open" | "expanded">
  /** The PR's agent threads and their panel (spec 121); absent outside a PR. */
  agentThreads?: Pick<AgentThreadsState, "open" | "threads" | "highlightedIndex" | "hide" | "composing" | "linkedSession" | "linkedTitle" | "slash" | "streaming" | "openShelves" | "toggledThreads" | "openOnly" | "filter" | "filterInput">
  /** The review's edits made from riff (spec 122); absent where nothing loads them. */
  edits?: Pick<EditsState, "snapshot">
  /** The agent panel's textarea, read while its composer is open. */
  agentComposer?: Pick<ComposerHandle, "value">
  /** The keymap's command `keys` (command-keys.ts); the keys are built after the pass. */
  getCommandKeys: () => ReadonlyMap<string, string>
  /** What React… acts on: whatever has focus now (reactionTargetOf). */
  reactionTarget: () => ReactionTarget | null
  // Helper
  updateFileTreePanel: () => void
  /** Hands the pass's snapshot to every view that derives its own model from it. */
  publishFrame: (frame: Frame) => void
}

/**
 * One render pass: it draws the diff views, publishes the frame every
 * other island follows, and mounts the view the content row shows. The
 * diff views draw ahead of publish because the frame carries their readout.
 */
export function createFramePass(ctx: FramePassContext): () => void {
  const errorText = keepAlive(new TextRenderable(ctx.renderer, { fg: colors.error }))
  const emptyText = keepAlive(new TextRenderable(ctx.renderer, { content: "No changes to display", fg: colors.textDim }))
  const diffPass = createDiffPass(ctx)

  return function render() {
    // The blame peek blames a line of the diff; kept across a switch it would come back over a line it no longer names.
    if (ctx.getState().viewMode !== "diff") ctx.blamePeek.close()
    // The two thread panels share a column. Opening the agent panel closes
    // the human one where it opens; the human one has many ways to open,
    // so the agent panel gives way to it here, and the keys go with it.
    if (ctx.agentThreads?.open() && ctx.getState().inlineCommentOverlay.open) ctx.agentThreads.hide()
    if (ctx.getState().focusedPanel === "agent-threads" && !ctx.agentThreads?.open()) {
      ctx.setState((s) => ({ ...s, focusedPanel: s.inlineCommentOverlay.open ? "comments" : "diff" }))
    }
    const state = ctx.getState()
    // The code peek draws a comment the thread panel shows. Once the panel
    // is closed or the comment has left it, by a resolve under open-only, a
    // delete, a poll or a reload, the peek would draw nothing yet keep
    // holding the Esc, q and c that close it.
    const peeked = ctx.codePeek.id()
    if (peeked !== null && !threadPanelShows(state, peeked)) ctx.codePeek.close()
    const vimState = ctx.getVimState()
    const mapping = ctx.getLineMapping()
    const searchState = ctx.getSearchState()
    const flashState = ctx.getFlashState()
    const now = Date.now()

    ctx.updateFileTreePanel()
    // After the panel update, which sets the width the diff pane is measured against.
    const splitOn = isSplitOn(state, ctx.split)
    const help = { open: ctx.help.open(), scroll: ctx.help.scroll() }
    const asked = ctx.confirm.dialog()
    const confirmDialog = asked ? confirmDialogModel(asked) : null
    const pickingSession = ctx.sessionPicker?.snapshot() ?? null
    const sessionPicker = pickingSession ? sessionPickerModel(pickingSession, ctx.renderer.height, now) : null
    const syncPreview = ctx.syncPreview.open() ? ctx.syncPreview.snapshot() : null
    const reviewPreview = ctx.reviewPreview.open() ? ctx.reviewPreview.snapshot() : null
    const filePicker = ctx.filePicker.open() ? ctx.filePicker.snapshot() : null
    const commentsPicker = ctx.commentsPicker.open() ? ctx.commentsPicker.snapshot() : null
    const occurrencePicker = ctx.occurrencePicker.open() ? ctx.occurrencePicker.snapshot() : null
    const marksPicker = ctx.marksPicker.open() ? ctx.marksPicker.snapshot() : null
    const commitPicker = ctx.commitPicker.open() ? ctx.commitPicker.snapshot() : null
    const actionMenu = ctx.actionMenu.open() ? ctx.actionMenu.snapshot() : null
    const linePeek = ctx.linePeek.open() ? ctx.linePeek.snapshot() : null
    const blamePeek = ctx.blamePeek.peek()
    const marks = ctx.marks.marks()
    const feed = ctx.activityFeed.snapshot()
    const visit = ctx.visit.watermark()
    const chatOpen = ctx.chatColumn.open()
    const agentThreads = ctx.agentThreads
      ? {
          open: ctx.agentThreads.open(),
          threads: ctx.agentThreads.threads(),
          highlightedIndex: ctx.agentThreads.highlightedIndex(),
          composing: ctx.agentThreads.composing(),
          composerText: ctx.agentThreads.composing() && ctx.agentComposer && !ctx.renderer.isDestroyed ? ctx.agentComposer.value() : "",
          linked: ctx.agentThreads.linkedSession() !== null,
          linkedName: ctx.agentThreads.linkedTitle() ?? ctx.agentThreads.linkedSession(),
          slash: ctx.agentThreads.slash(),
          streaming: ctx.agentThreads.streaming(),
          openShelves: ctx.agentThreads.openShelves(),
          toggledThreads: ctx.agentThreads.toggledThreads(),
          openOnly: ctx.agentThreads.openOnly(),
          filter: ctx.agentThreads.filter(),
          filterInput: ctx.agentThreads.filterInput(),
        }
      : null
    const focused = diffCursorShown(state, {
      prompt: promptOpenIn(state, searchState, { filePicker, commentsPicker, occurrencePicker, marksPicker, commitPicker, actionMenu, feed, agentThreads }),
      help: help.open,
      confirm: confirmDialog !== null || sessionPicker !== null,
      syncPreview: syncPreview !== null,
      reviewPreview: reviewPreview !== null,
      filePicker: filePicker !== null,
      commentsPicker: commentsPicker !== null,
      occurrencePicker: occurrencePicker !== null,
      marksPicker: marksPicker !== null,
      commitPicker: commitPicker !== null,
      actionMenu: actionMenu !== null,
      linePeek: linePeek !== null,
      blamePeek: blamePeek !== null,
    }, chatOpen)

    const prInfoPanel = ctx.getPrInfoPanel()
    const { slot, withTree } = viewSlotOf(state, { overview: prInfoPanel !== null })
    // Mounted once the frame is published.
    const view = viewOf(slot)
    const edits = ctx.edits?.snapshot() ?? null
    diffPass.draw({
      edits: edits?.drawn ?? [],
      state,
      vimState,
      mapping,
      searchState,
      flashState,
      blameColumns: ctx.blameColumns.columns(),
      marks,
      focused,
      diffShown: slot === "diff",
      splitOn,
    })

    if (visit) {
      const conversationOpen = state.viewMode === "state" && !!prInfoPanel?.isSectionExpandedNamed("conversation")
      ctx.visit.markSeen(commentsSeenOnScreen(state, { conversationOpen }))
    }

    const frame: Frame = {
      state,
      vimState,
      mapping,
      searchState,
      flashState,
      cachedCurrentUser: ctx.getCachedCurrentUser(),
      width: ctx.renderer.width,
      height: ctx.renderer.height,
      now,
      diff: diffPass.readout(splitOn, state.viewMode, vimState),
      chatOpen,
      chatExpanded: ctx.chatColumn.expanded(),
      help,
      confirmDialog,
      sessionPicker,
      syncPreview,
      reviewPreview,
      pendingReview: ctx.pendingReview.review(),
      toast: ctx.toast.current(),
      lastRefreshedAt: ctx.lastRefresh.at(),
      prCommentInput: ctx.prCommentInput.current(),
      prInfoFilter: { filter: ctx.prInfoFilter.filter(), filterInput: ctx.prInfoFilter.filterInput() },
      filePicker,
      commentsPicker,
      occurrencePicker,
      marksPicker,
      marks,
      feed,
      visit,
      commitPicker,
      actionMenu,
      actionFocus: { reactionTarget: ctx.reactionTarget(), pendingEdits: pendingEditCount(ctx.edits?.snapshot().counts ?? { pending: 0, stale: 0, failed: 0, hand: 0, withOpencode: 0, verified: 0 }) },
      linePeek,
      blamePeek,
      mentions: { pool: ctx.mentions.pool(), searching: ctx.mentions.searching() },
      commentDrafts: ctx.commentDrafts.drafts(),
      // The textarea's buffer goes with the renderer, and a toast's timer can still render after that.
      composerText: state.inlineCommentOverlay.mode !== "view" && !ctx.renderer.isDestroyed ? ctx.composer.value() : "",
      composerPickers: { mention: ctx.composerPickers.mention(), emoji: ctx.composerPickers.emoji(), symbol: ctx.composerPickers.symbol() },
      codePeekId: ctx.codePeek.id(),
      commandKeys: ctx.getCommandKeys(),
      agentThreads,
      edits,
    }

    // The composer and the prompts focus their fields as publish's first
    // followers; the chat, which takes the keys only while neither is up, and
    // the review preview, which focuses its summary as it opens, follow them,
    // all before this call returns.
    ctx.publishFrame(frame)

    ctx.shell.setView(view, { withTree })

    function viewOf(shown: ViewSlot) {
      switch (shown) {
        case "error":
          errorText.content = `Error: ${state.error}`
          return errorText
        case "overview":
          return prInfoPanel!.getContainer()
        case "feed":
          return ctx.feed.host
        case "empty":
          return emptyText
        case "diff":
          return splitOn ? ctx.split.island.host : ctx.unified.island.host
      }
    }
  }
}

function threadPanelShows(state: AppState, commentId: string): boolean {
  return state.inlineCommentOverlay.open && getInlineCommentOverlayComments(state).some((c) => c.id === commentId)
}

