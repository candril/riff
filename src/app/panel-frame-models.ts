import {
  getCommentsPanelScopeFilename,
  getInlineCommentOverlayComments,
  getInlineCommentOverlayHiddenThreadCount,
} from "../state"
import { unseenComments } from "../utils/visit"
import { visibleFeedEvents, visibleFeedRows } from "../features/feed/rows"
import { collectMentionCandidates } from "../utils/mentions"
import { composerSymbolCandidates } from "../utils/diff-symbols"
import { draftIn } from "../features/inline-comment-overlay/drafts-state"
import { replyTargetOf } from "../features/inline-comment-overlay/reply-target"
import type { ThreadPanelInput } from "../components/thread-panel-model"
import { feedModel, type FeedModel } from "../components/feed-model"
import { flashLabelsOn } from "../vim-diff/flash-state"
import { columnWidthsOf } from "./column-widths"
import { threadPanelGeometry } from "./thread-panel-geometry"
import { diffPaneHeight } from "./diff-layout"
import { composerRows, threadViewportRows } from "../components/thread-rows-estimate"
import type { ReplyTarget } from "../features/inline-comment-overlay/reply-target"
import type { ComposerModel } from "./composer-model"
import type { Comment } from "../types"
import { agentHiddenThreadCount, agentPanelThreads, agentThreadStatuses, agentThreadsAsComments } from "../features/agent-threads/adapter"
import { slashPicker } from "../features/agent-threads/slash"
import { chatInputFocused } from "./diff-focus"
import { promptOpenIn } from "./open-prompt"
import type { Frame } from "./frame"

/** What the thread panel is handed for `frame`, or null while it is closed. */
export function threadPanelFrameInput({ state, cachedCurrentUser, chatOpen, chatExpanded, flashState, width, height, now, mentions, commentDrafts, composerText, composerPickers, visit }: Frame): (ThreadPanelInput & { now: number }) | null {
  const overlay = state.inlineCommentOverlay
  if (!overlay.open) return null
  const panel = threadPanelGeometry(state, { open: chatOpen, expanded: chatExpanded }, { width, height }, () => composerText)
  return {
    comments: getInlineCommentOverlayComments(state),
    viewer: cachedCurrentUser,
    scopeFilename: getCommentsPanelScopeFilename(state),
    composeFilename: overlay.filename,
    line: overlay.line,
    replyTarget: replyTargetOf(state),
    note: overlay.note === true,
    conversation: overlay.conversation === true,
    mode: overlay.mode,
    appMode: state.appMode,
    highlightedIndex: overlay.highlightedIndex,
    editingId: overlay.editingId,
    draft: draftIn(commentDrafts, { filename: overlay.filename, line: overlay.line, side: overlay.side }),
    focused: state.focusedPanel === "comments",
    expanded: overlay.expanded,
    width: panel.width,
    viewportRows: panel.budget.viewportRows,
    pickerRoom: panel.pickerRoom,
    mentionPicker: composerPickers.mention,
    emojiPicker: composerPickers.emoji,
    mentionCandidates: collectMentionCandidates(state, mentions.pool),
    mentionSearchQuery: mentions.searching,
    symbolPicker: composerPickers.symbol,
    symbolCandidates: composerPickers.symbol ? composerSymbolCandidates(state) : [],
    expandedThreadIds: overlay.expandedThreadIds,
    openShelves: overlay.openShelves,
    unseenIds: new Set(unseenComments(state.comments, visit).map((comment) => comment.id)),
    filter: overlay.filter,
    filterInput: overlay.filterInput,
    openOnly: state.threadPanelOpenOnly ? { hidden: getInlineCommentOverlayHiddenThreadCount(state) } : null,
    flashLabels: flashLabelsOn(flashState, "comments"),
    now,
  }
}

const NONE: ReadonlySet<string> = new Set()

/**
 * What the agent panel is handed for `frame` (spec 121), or null while it is
 * closed. The human panel takes the column whenever it is open.
 */
export function agentThreadPanelFrameInput({ state, agentThreads, chatOpen, chatExpanded, width, height, now }: Frame): AgentThreadPanelInput | null {
  if (!agentThreads?.open || state.inlineCommentOverlay.open) return null
  const panelView = { openOnly: agentThreads.openOnly === true, filter: agentThreads.filter ?? "" }
  const shown = agentPanelThreads(agentThreads.threads, panelView)
  const comments = agentThreadsAsComments(shown, agentThreads.streaming)
  const composing = agentThreads.composing ?? null
  const panelWidth = columnWidthsOf({ ...state, chatOpen, chatExpanded, agentThreadsOpen: true }, width).threads
  const replyTarget = composing?.kind === "reply" ? agentReplyTarget(comments, composing.threadId) : null
  const composerHeight = composing ? composerRows(agentThreads.composerText ?? "", panelWidth, replyTarget !== null) : null
  const panelRows = diffPaneHeight(height)
  const pickerRoom = composerHeight === null ? 0 : panelRows - 1 - composerHeight
  const anchor = composing?.kind === "new" ? composing.anchor : null
  return {
    comments,
    viewer: null,
    scopeFilename: null,
    composeFilename: anchor?.filename ?? "",
    line: anchor?.line ?? 0,
    replyTarget,
    note: false,
    mode: composing ? "compose" : "view",
    appMode: state.appMode,
    highlightedIndex: agentThreads.highlightedIndex,
    editingId: null,
    draft: "",
    focused: state.focusedPanel === "agent-threads",
    expanded: state.inlineCommentOverlay.expanded,
    width: panelWidth,
    // The agent panel has no row of key hints while it does not have focus.
    viewportRows: threadViewportRows(panelRows, composerHeight ?? (state.focusedPanel === "agent-threads" ? null : 0)),
    pickerRoom: pickerRoom > 0 ? pickerRoom : null,
    mentionPicker: null,
    commandPicker: composing ? slashPicker(agentThreads.linked === true, agentThreads.slash ?? null) : null,
    emojiPicker: null,
    mentionCandidates: [],
    mentionSearchQuery: null,
    symbolPicker: null,
    symbolCandidates: [],
    expandedThreadIds: agentThreads.toggledThreads ?? NONE,
    openShelves: agentThreads.openShelves ?? NONE,
    unseenIds: NONE,
    filter: agentThreads.filter ?? "",
    filterInput: agentThreads.filterInput === true,
    openOnly: agentThreads.openOnly ? { hidden: agentHiddenThreadCount(agentThreads.threads, panelView) } : null,
    flashLabels: new Map(),
    agent: {
      statuses: agentThreadStatuses(agentThreads.threads, agentThreads.streaming),
      ...(anchor?.startLine !== undefined ? { startLine: anchor.startLine } : {}),
      session: agentThreads.linkedName ?? null,
    },
    now,
    composer: composing
      ? {
          key: composing.kind === "reply" ? `agent:reply:${composing.threadId}` : `agent:new:${anchor ? `${anchor.filename}:${anchor.startLine ?? anchor.line}-${anchor.line}:${anchor.side}` : "pr"}`,
          initialValue: "",
          mode: "compose",
          // `/opencode` is offered only where it can be delivered.
          placeholder: agentThreads.linked ? "Ask riff's agent, or /opencode…" : "Ask riff's agent…",
        }
      : null,
  }
}

/** The agent panel's input, and its composer's session while one is open. */
export type AgentThreadPanelInput = ThreadPanelInput & { now: number; composer: (ComposerModel & { placeholder: string }) | null }

function agentReplyTarget(comments: Comment[], threadId: string): ReplyTarget | null {
  const thread = comments.filter((c) => c.id === threadId || c.inReplyTo === threadId)
  const root = thread[0]
  return root ? { root, last: thread[thread.length - 1]! } : null
}

/**
 * The activity feed for `frame`, or null while another view is up, so it does
 * no work for a screen it is not on. An error takes the screen from it.
 */
export function feedFrameModel({ state, feed, visit, flashState, height, now }: Frame): FeedModel | null {
  if (state.error || state.viewMode !== "feed") return null
  return feedModel({
    events: visibleFeedEvents(feed, state.comments, visit),
    rows: visibleFeedRows(feed, state.comments, visit),
    feed,
    unseenIds: new Set(unseenComments(state.comments, visit).map((comment) => comment.id)),
    flashLabels: flashLabelsOn(flashState, "feed"),
    loading: feed.loading,
    now,
    height,
  })
}

/** The chat column for `frame`, or null while it is closed. */
export function chatColumnFrameModel(frame: Frame): { width: number; focused: boolean } | null {
  const { state, chatOpen, chatExpanded, searchState, width, help, confirmDialog, syncPreview, reviewPreview, filePicker, commentsPicker, occurrencePicker, marksPicker, commitPicker, actionMenu, linePeek, blamePeek } = frame
  if (!chatOpen) return null
  const outside = {
    prompt: promptOpenIn(state, searchState, frame),
    help: help.open,
    confirm: confirmDialog !== null || !!frame.sessionPicker,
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
  }
  return { width: columnWidthsOf({ ...state, chatOpen, chatExpanded, agentThreadsOpen: frame.agentThreads?.open }, width).chat, focused: chatInputFocused(state, outside, chatOpen) }
}

export interface PrInfoPanelFrameModel {
  flashLabels: Map<string, string>
  filterOpen: boolean
  filter: string
  commentInput: { open: boolean; text: string; loading: boolean; error: string | null }
}

/**
 * What the PR info panel is handed for `frame`. Never null: the panel lives
 * on while another view is up, and is kept in step with the state all along.
 */
export function prInfoPanelFrameModel({ flashState, prCommentInput, prInfoFilter }: Frame): PrInfoPanelFrameModel {
  return {
    flashLabels: flashLabelsOn(flashState, "state"),
    filterOpen: prInfoFilter.filterInput,
    filter: prInfoFilter.filter,
    commentInput: prCommentInput,
  }
}
