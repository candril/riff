import type { DiffFile } from "./utils/diff-parser"
import type { FileTreeNode } from "./utils/file-tree"
import { treeRowsOf } from "./components/FileTree"
import type { Comment, ReviewSession, AppMode, FileReviewStatus, ViewedStats, ReactionContent, ReactionSummary, ReactionTarget } from "./types"
import { groupIntoThreads, isThreadCollapsed, panelItems, panelStops, shelfId, threadRootId, type ThreadFolds } from "./utils/threads"
import { markStaleFiles } from "./utils/viewed-status"
import { conversationEntries } from "./features/inline-comment-overlay/conversation"
import type { BranchPr } from "./providers/current-pr"
import type { PrInfo, PrCommit, PendingReview } from "./providers/github/types"
import type { IgnoreMatcher } from "./utils/ignore"
import type { FilePickerState } from "./features/file-picker/state"
import type { CommentsPickerState } from "./features/comments-picker/state"
import type { OccurrencePickerState } from "./features/occurrence-picker/state"
import type { MarksPickerState } from "./features/marks/picker-state"
import type { CommitPickerState } from "./features/commit-picker/state"
import type { ActionMenuState } from "./features/action-menu/state"
import type { ActivityFeedState } from "./features/feed/state"
import type { PrInfoFilterState } from "./features/pr-info-panel/filter-state"
import type { CommitDiff } from "./features/commit-scope/diffs-state"

/**
 * Which of the three surfaces is on screen (spec 064): the PR's state, the
 * feed of what happened to it, or the diff. State and feed describe a pull
 * request, so only the diff exists in local mode.
 */
export type ViewMode = "state" | "feed" | "diff"

/**
 * Inline comment overlay state (spec 039).
 *
 * Single surface for every comment action — read, reply, edit, delete,
 * resolve, submit. Opened with `Enter` on a commented line (view mode)
 * or `c` on any line (compose mode). Replaces the read-only ThreadPreview
 * modal that used to fill this slot.
 */
export type InlineCommentOverlayMode = "view" | "compose" | "edit"

export interface InlineCommentOverlayState {
  /** `Ctrl-f`: what the panel's comments are narrowed to (spec 065). */
  filter: string
  filterInput: boolean
  open: boolean
  mode: InlineCommentOverlayMode
  /** Filename the panel is scoped to. View mode shows every comment in
   *  this file; compose/edit mode anchors a new comment / edit at
   *  (filename, line, side). */
  filename: string
  /** Line number — only meaningful for compose/edit mode. */
  line: number
  /** First line of the block the composer was opened on, when that was a
   *  selection rather than one line (spec 076). */
  startLine?: number
  /** The root comment of the thread this composer answers — what `r` means
   *  beside `c` and `n`. A line can hold several threads, so the composer
   *  carries which one rather than finding it by line; undefined starts a
   *  comment or thread of its own (spec 081). */
  replyTo?: string
  /** riff has the line; GitHub cannot anchor to it. What is written here is
   *  a note, and the composer says so before anything is typed (spec 085). */
  note?: boolean
  /** The anchored line as it read when the composer opened, hashed — what
   *  will say the line moved (spec 083). */
  anchorHash?: string
  /** The composer writes to the PR's conversation, replying to or editing
   *  one of its entries (spec 119): what it sends goes to GitHub, never to
   *  the comment store. */
  conversation?: boolean
  /** Which side (LEFT/RIGHT) — only meaningful for compose/edit mode. */
  side: "LEFT" | "RIGHT"
  /** Index of the currently highlighted comment in the derived list.
   *  Target of view-mode actions (d, S, R, E, x) and of the palette
   *  React… submenu (spec 042). */
  highlightedIndex: number
  /** Draft body shown in the inline composer when in compose / edit mode. */
  input: string
  /** Comment id being edited (only meaningful in edit mode). */
  editingId: string | null
  /** Wider layout when the panel is the user's primary focus
   *  (toggle with Ctrl-e, mirrors the file tree's expand). */
  expanded: boolean
  /** Root comment ids the user has explicitly expanded. Resolved threads
   *  collapse to a single header row by default; `za` toggles a
   *  thread into this set, revealing its body + replies. Outdated
   *  threads use the same set to reveal the original diff hunk. Cleared
   *  when the panel closes. */
  expandedThreadIds: ReadonlySet<string>
  /** The files whose shelf of resolved threads is open: resolved threads
   *  sit behind one row per file until the reader asks for them. Cleared
   *  when the panel closes. */
  openShelves: ReadonlySet<string>
}

/**
 * PR info panel state
 */
export type PRInfoPanelSection =
  | 'description'
  | 'previews'
  | 'checks'
  | 'conversation'
  | 'files'
  | 'commits'

/**
 * Application state
 */
export interface AppState {
  // App mode
  appMode: AppMode
  /** riff was pointed at a path and is showing files, not a diff (spec 084).
   *  Nothing here can be anchored for GitHub, and there is no revision
   *  behind it to describe. */
  fileMode: boolean

  // Diff data
  files: DiffFile[]
  fileTree: FileTreeNode[]

  // View mode and file selection
  viewMode: ViewMode
  // The view `i`/`a`/`d` return to when the key of the current view is
  // pressed again. One slot, not a stack (spec 064).
  previousView: ViewMode | null
  selectedFileIndex: number | null  // null = no file selected, show all
  treeHighlightIndex: number        // Highlighted item in tree (for navigation)
  // Tree multi-select (visual-line mode in the sidebar). When non-null,
  // the range between this path and the row under the cursor is selected.
  // Stored as a node.path (not an index) so expand/collapse doesn't drift
  // the anchor; it's only auto-cleared if the anchor row vanishes entirely.
  treeSelectionAnchor: string | null

  // UI state
  /** File-tree path filter (`/` in the tree). Empty when off. */
  treeFilter: string
  /** True while the filter prompt is capturing keys. */
  treeFilterInput: boolean
  showFilePanel: boolean
  filePanelExpanded: boolean  // When true, file panel takes full width
  /** `agent-threads`: the agent panel (spec 121), whose open flag is its factory's; the frame pass moves focus off it once it closes. */
  focusedPanel: "tree" | "diff" | "comments" | "agent-threads" | "chat"

  // Comment state - comments stored separately from session
  session: ReviewSession | null
  comments: Comment[]

  // Source info
  source: string
  description: string
  branchInfo: string | null
  error: string | null

  // PR info (only in PR mode)
  prInfo: PrInfo | null
  
  // Commits in this diff (PR commits or local commits)
  commits: PrCommit[]
  
  // File review status (viewed/reviewed tracking)
  fileStatuses: Map<string, FileReviewStatus>
  viewedStats: ViewedStats

  // Inline comment overlay state (spec 039 — actionable thread overlay)
  inlineCommentOverlay: InlineCommentOverlayState
  
  // Ignore patterns state
  ignoredFiles: Set<string>          // Filenames matching ignore patterns
  showHiddenFiles: boolean           // Toggle to show/hide ignored files in tree
  /** The thread panel shows only threads that are neither resolved nor
   *  outdated. Top level so it outlives the panel closing (spec 039). */
  threadPanelOpenOnly: boolean
  /** The file tree shows only files not yet viewed. Top level so it
   *  outlives the panel being hidden. */
  treeUnviewedOnly: boolean
  /** The one viewed file the tree still shows while `treeUnviewedOnly` is
   *  on: the one the reader is on, so the highlight never loses its row. */
  treeKeptFile: string | null
  ignoreMatcher: IgnoreMatcher | null  // The matcher instance (null = no patterns)
  
  // Commit filtering - view changes from a specific commit
  /** The PR the branch already has, in local mode (spec 079). */
  branchPr: BranchPr | null
  viewingCommit: string | null       // null = all commits, else the newest commit in scope
  /** Every commit in scope, newest first, when more than one is (spec 078). */
  viewingCommitScope: string[] | null
  allFiles: DiffFile[]               // Full PR diff files (preserved when filtering by commit)
  allFileTree: FileTreeNode[]        // Full PR file tree (preserved when filtering by commit)
}

/**
 * Create initial state
 */
export function createInitialState(
  files: DiffFile[],
  fileTree: FileTreeNode[],
  source: string,
  description: string,
  error: string | null = null,
  session: ReviewSession | null = null,
  comments: Comment[] = [],
  appMode: AppMode = "local",
  prInfo: PrInfo | null = null,
  ignoreMatcher: IgnoreMatcher | null = null
): AppState {
  // Compute ignored files from matcher
  const ignoredFiles = ignoreMatcher
    ? ignoreMatcher.computeIgnoredSet(files)
    : new Set<string>()

  return {
    appMode,
    fileMode: false,
    files,
    fileTree,
    viewMode: appMode === "pr" ? "state" : "diff",
    previousView: null,
    selectedFileIndex: null,        // Default: no file selected, show all
    treeHighlightIndex: 0,          // Start highlight at first item
    treeSelectionAnchor: null,      // No multi-select active
    // In PR mode we open on the PR overview (spec 041), so the tree
    // sidebar starts hidden and the user reveals it with Ctrl+B. In
    // local mode the diff is the first thing shown, so keep the tree
    // visible when there's more than one file to navigate.
    treeFilter: "",
    treeFilterInput: false,
    showFilePanel: appMode === "pr" ? false : files.length > 1,
    filePanelExpanded: false,
    focusedPanel: "diff",
    session,
    comments,
    source,
    description,
    branchInfo: null,
    error,
    prInfo,
    commits: [],
    fileStatuses: new Map(),
    viewedStats: { total: files.length - ignoredFiles.size, viewed: 0, outdated: 0 },
    inlineCommentOverlay: {
      filter: "",
      filterInput: false,
      open: false,
      mode: "view",
      filename: "",
      line: 0,
      side: "RIGHT",
      highlightedIndex: 0,
      input: "",
      editingId: null,
      expanded: false,
      expandedThreadIds: new Set(),
      openShelves: new Set(),
    },
    ignoredFiles,
    showHiddenFiles: false,
    threadPanelOpenOnly: false,
    treeUnviewedOnly: false,
    treeKeptFile: null,
    ignoreMatcher,
    branchPr: null,
    viewingCommit: null,
    viewingCommitScope: null,
    allFiles: files,
    allFileTree: fileTree,
  }
}

/**
 * Select a file (scopes views to that file).
 * If the app is in PR view, automatically switches to diff view — picking
 * a file from tree, file picker, Enter-on-files-section, etc. all funnel
 * through here so the view switch is one rule (spec 041).
 */
export function selectFile(state: AppState, index: number | null): AppState {
  if (index !== null && (index < 0 || index >= state.files.length)) return state
  return {
    ...state,
    viewMode: state.viewMode === "state" ? "diff" : state.viewMode,
    selectedFileIndex: index,
  }
}

/**
 * Give a listed file the content that was read for it (spec 084).
 *
 * File mode lists names and reads the file you open, so a file's rows only
 * exist once this has run for it.
 */
export function setFileDiff(state: AppState, filename: string, content: string): AppState {
  const index = state.files.findIndex((file) => file.filename === filename)
  if (index === -1) return state

  const files = [...state.files]
  files[index] = { ...files[index]!, content }
  return { ...state, files }
}

/**
 * Clear file selection (show all)
 *
 * File mode has no such view: a repository read as one scroll of every file
 * end to end is not something anyone wants, and the tree is how you move
 * between files there (spec 084).
 */
export function clearFileSelection(state: AppState): AppState {
  if (state.fileMode) return state
  return {
    ...state,
    viewMode: state.viewMode === "state" ? "diff" : state.viewMode,
    selectedFileIndex: null,
  }
}

/**
 * Move tree highlight (navigation, not selection).
 *
 * Preserves `treeSelectionAnchor` — when multi-select is active, j/k extend
 * the derived range without touching the anchor.
 */
export function moveTreeHighlight(state: AppState, delta: number, maxIndex: number): AppState {
  const newIndex = Math.max(0, Math.min(state.treeHighlightIndex + delta, maxIndex))
  return {
    ...state,
    treeHighlightIndex: newIndex,
  }
}

/**
 * Enter tree multi-select mode: anchor the range at the current highlight.
 * Idempotent — callers pass the node.path they want to anchor at.
 */
export function setTreeSelectionAnchor(state: AppState, anchorPath: string): AppState {
  return { ...state, treeSelectionAnchor: anchorPath }
}

/**
 * Exit tree multi-select mode.
 */
export function clearTreeSelectionAnchor(state: AppState): AppState {
  if (state.treeSelectionAnchor === null) return state
  return { ...state, treeSelectionAnchor: null }
}

/**
 * Go to a view, or back out of it (spec 064).
 *
 * Pressing the key of the view you are in returns you to the one you came
 * from — one slot of history, not a stack, so `i i i` means something a
 * reader can predict. State and feed are no-ops in local mode: there is no
 * pull request to describe.
 */
export function switchView(state: AppState, target: ViewMode): AppState {
  if (target !== "diff" && state.appMode !== "pr") return state
  if (state.viewMode !== target) {
    return { ...state, viewMode: target, previousView: state.viewMode, focusedPanel: "diff" }
  }

  const back = state.previousView
  if (!back || back === target) return state
  return { ...state, viewMode: back, previousView: target, focusedPanel: "diff" }
}

/**
 * Switch to the PR overview. No-op outside PR mode.
 *
 * The file selection stays as the diff left it: the diff is a view of its
 * own now, and it keeps its place while you are looking at something else
 * (spec 064).
 */
export function enterPrView(state: AppState): AppState {
  return switchView(state, "state")
}

/** Switch to the diff view, preserving file selection (spec 041). */
export function enterDiffView(state: AppState): AppState {
  return {
    ...state,
    viewMode: "diff",
    focusedPanel: "diff",
  }
}

/**
 * Which surface `Ctrl-f` narrows (spec 065). Whatever has focus: the
 * comments panel while it holds the keyboard, otherwise the view you are
 * looking at, and the file tree for the diff — filtering "the files" is what
 * narrowing a diff means.
 */
export type FilterTarget = StateFilterTarget | "feed" | "state" | "agent-threads"

export function filterTarget(state: AppState): FilterTarget {
  // Focus leaves the agent panel as it closes (frame-pass.ts), so the focus alone says it is up.
  if (state.focusedPanel === "agent-threads") return "agent-threads"
  if (state.inlineCommentOverlay.open && state.focusedPanel === "comments") return "comments"
  if (state.viewMode === "feed") return "feed"
  if (state.viewMode === "state") return "state"
  return "tree"
}

/**
 * The surfaces whose filter AppState holds, which the functions below take.
 * The feed's and the PR overview's are in their factories;
 * src/app/view-filter.ts routes there.
 */
export type StateFilterTarget = "tree" | "comments"

/** Open `target`'s filter prompt, keeping what it already has. */
export function startViewFilter(state: AppState, target: StateFilterTarget): AppState {
  switch (target) {
    case "comments":
      return { ...state, inlineCommentOverlay: { ...state.inlineCommentOverlay, filterInput: true } }
    case "tree":
      // A hidden tree cannot show what the filter left.
      return { ...startTreeFilter(state), showFilePanel: true, focusedPanel: "tree" }
  }
}

export function setViewFilter(state: AppState, target: StateFilterTarget, value: string): AppState {
  switch (target) {
    case "comments":
      return {
        ...state,
        inlineCommentOverlay: { ...state.inlineCommentOverlay, filter: value, highlightedIndex: 0 },
      }
    case "tree":
      return setTreeFilter(state, value)
  }
}

/** Enter: keep what the filter left and hand navigation back. */
export function commitViewFilter(state: AppState, target: StateFilterTarget): AppState {
  switch (target) {
    case "comments":
      return { ...state, inlineCommentOverlay: { ...state.inlineCommentOverlay, filterInput: false } }
    case "tree":
      return commitTreeFilter(state)
  }
}

/** Escape: drop the filter entirely. */
export function clearViewFilter(state: AppState, target: StateFilterTarget): AppState {
  switch (target) {
    case "comments":
      return {
        ...state,
        inlineCommentOverlay: { ...state.inlineCommentOverlay, filter: "", filterInput: false },
      }
    case "tree":
      return clearTreeFilter(state)
  }
}

/**
 * The pickers whose state lives in a factory of its own; one object, so each
 * picker that moves out of AppState adds a field rather than a parameter.
 */
export interface PromptPickers {
  filePicker: Pick<FilePickerState, "open">
  commentsPicker: Pick<CommentsPickerState, "open">
  occurrencePicker: Pick<OccurrencePickerState, "open">
  marksPicker: Pick<MarksPickerState, "open">
  commitPicker: Pick<CommitPickerState, "open">
  actionMenu: Pick<ActionMenuState, "open">
  activityFeed: Pick<ActivityFeedState, "filterInput">
  prInfoFilter: Pick<PrInfoFilterState, "filterInput">
}

/**
 * Whether one of the one-line prompts is up. They share a single input
 * widget, which draws its own cursor — so nothing else should be placing
 * the terminal cursor while one is open (spec 065).
 */
export function promptOpen(state: AppState, pickers: PromptPickers): boolean {
  return (
    pickers.actionMenu.open() ||
    pickers.filePicker.open() ||
    pickers.commentsPicker.open() ||
    pickers.marksPicker.open() ||
    pickers.occurrencePicker.open() ||
    pickers.commitPicker.open() ||
    state.treeFilterInput ||
    pickers.activityFeed.filterInput() ||
    pickers.prInfoFilter.filterInput() ||
    state.inlineCommentOverlay.filterInput
  )
}

/**
 * Get the currently selected file (or null if showing all)
 */
export function getSelectedFile(state: AppState): DiffFile | null {
  if (state.selectedFileIndex === null) return null
  return state.files[state.selectedFileIndex] ?? null
}

/**
 * Open the file-tree filter prompt, keeping whatever is already filtered so
 * `/` can refine rather than restart.
 */
export function startTreeFilter(state: AppState): AppState {
  return { ...state, treeFilterInput: true }
}

/** Type into the filter. The highlight is clamped by the tree renderer. */
export function setTreeFilter(state: AppState, treeFilter: string): AppState {
  return { ...state, treeFilter, treeHighlightIndex: 0 }
}

/** Accept the filter and go back to navigating what it left. */
export function commitTreeFilter(state: AppState): AppState {
  return { ...state, treeFilterInput: false }
}

/** Drop the filter entirely. */
export function clearTreeFilter(state: AppState): AppState {
  return { ...state, treeFilter: "", treeFilterInput: false, treeHighlightIndex: 0 }
}

/**
 * Toggle file panel visibility
 */
export function toggleFilePanel(state: AppState): AppState {
  return {
    ...state,
    showFilePanel: !state.showFilePanel,
  }
}

/**
 * Toggle file panel expanded mode (full width vs normal)
 */
export function toggleFilePanelExpanded(state: AppState): AppState {
  return {
    ...state,
    filePanelExpanded: !state.filePanelExpanded,
  }
}

/**
 * `Ctrl-l`: one panel right along tree → diff → comments → chat, skipping
 * what is not open. The agent panel stands where the comments panel does,
 * and only one of them is ever open (spec 121).
 */
export function focusRight(state: AppState, chatOpen: boolean, agentThreadsOpen = false): AppState {
  switch (state.focusedPanel) {
    case "tree":
      // Leaving the tree drops its visual-line selection, so it does not linger as dormant state.
      return { ...state, focusedPanel: "diff", treeSelectionAnchor: null }
    case "diff":
      if (state.inlineCommentOverlay.open) return { ...state, focusedPanel: "comments" }
      if (agentThreadsOpen) return { ...state, focusedPanel: "agent-threads" }
      return chatOpen ? { ...state, focusedPanel: "chat" } : state
    case "comments":
    case "agent-threads":
      return chatOpen ? { ...state, focusedPanel: "chat" } : state
    case "chat":
      return state
  }
}

/** `Ctrl-h`: one panel left along chat → comments → diff → tree, skipping what is not open. */
export function focusLeft(state: AppState, agentThreadsOpen = false): AppState {
  switch (state.focusedPanel) {
    case "chat":
      if (state.inlineCommentOverlay.open) return { ...state, focusedPanel: "comments" }
      return { ...state, focusedPanel: agentThreadsOpen ? "agent-threads" : "diff" }
    case "comments":
    case "agent-threads":
      return { ...state, focusedPanel: "diff" }
    case "diff":
      return state.showFilePanel ? { ...state, focusedPanel: "tree" } : state
    case "tree":
      return state
  }
}

/**
 * Update file tree (e.g., after toggling expansion)
 */
export function updateFileTree(state: AppState, fileTree: FileTreeNode[]): AppState {
  return {
    ...state,
    fileTree,
  }
}

/**
 * Add a comment to state
 */
export function addComment(state: AppState, comment: Comment): AppState {
  return {
    ...state,
    comments: [...state.comments, comment],
  }
}

/**
 * Delete a comment by id
 */
export function deleteComment(state: AppState, commentId: string): AppState {
  return {
    ...state,
    comments: state.comments.filter(c => c.id !== commentId),
  }
}

/**
 * Update thread resolved state on a root comment
 * The root comment is identified by its ID (thread ID matches root comment ID)
 */
export function setThreadResolved(state: AppState, rootCommentId: string, resolved: boolean): AppState {
  // Update the comment's resolved flag
  const newComments = state.comments.map(c =>
    c.id === rootCommentId ? { ...c, isThreadResolved: resolved } : c
  )

  const ov = state.inlineCommentOverlay
  const before = ov.open ? getInlineCommentOverlayDisplayOrder(state)[ov.highlightedIndex] : undefined
  // A fold the reader set flips the thread's default, and the default has just changed sides.
  const expandedThreadIds = ov.expandedThreadIds.has(rootCommentId)
    ? new Set([...ov.expandedThreadIds].filter((id) => id !== rootCommentId))
    : ov.expandedThreadIds
  const next: AppState = { ...state, comments: newComments, inlineCommentOverlay: { ...ov, expandedThreadIds } }

  // Resolving the highlighted thread takes it to its file's shelf, or out
  // of the panel with open-only on: the highlight stays at its index, on
  // what comes next, rather than going with it. Any other change keeps the
  // highlight on what it was on, wherever that moved to: a thread reopened
  // from the shelf is the one the reader means to go on with.
  const settledHere = resolved && before !== undefined && threadRootId(state.comments, before.id) === rootCommentId
  const kept = before && !settledHere
    ? getInlineCommentOverlayDisplayOrder(next).findIndex((c) => c.id === before.id)
    : -1
  return kept >= 0
    ? { ...next, inlineCommentOverlay: { ...next.inlineCommentOverlay, highlightedIndex: kept } }
    : clampInlineCommentOverlayHighlight(next)
}

// ============================================================================
// Viewed files
// ============================================================================

/** The diff's files marked viewed, which a load folds shut. */
export function viewedFilenames(state: AppState): string[] {
  return state.files
    .filter((file) => state.fileStatuses.get(file.filename)?.viewed)
    .map((file) => file.filename)
}

// ============================================================================
// Pending Review
// ============================================================================

/**
 * The draft's comments replace the previous draft's wholesale, because GitHub
 * hands back the whole draft each time.
 */
export function withPendingComments(
  state: AppState,
  review: PendingReview | null
): AppState {
  const nonPendingComments = state.comments.filter(c => c.status !== "pending")
  
  // A pending reply's parent could be a synced comment (gh-${id}) or another pending comment (pending-${id})
  const syncedGithubIds = new Set(nonPendingComments.filter(c => c.githubId).map(c => c.githubId))
  const pendingComments: Comment[] = review?.comments.map(pc => {
    let inReplyTo: string | undefined
    if (pc.inReplyToId) {
      if (syncedGithubIds.has(pc.inReplyToId)) {
        inReplyTo = `gh-${pc.inReplyToId}`
      } else {
        inReplyTo = `pending-${pc.inReplyToId}`
      }
    }
    return {
      id: `pending-${pc.id}`,
      filename: pc.path,
      line: pc.line,
      side: pc.side,
      body: pc.body,
      createdAt: new Date().toISOString(),
      status: "pending" as const,
      githubId: pc.id,
      author: review.user,
      inReplyTo,
    }
  }) ?? []
  
  return {
    ...state,
    comments: [...nonPendingComments, ...pendingComments],
  }
}

/**
 * A submitted draft's comments keep their REST ids on GitHub, so they stay
 * drawn as synced until the comment poll or a refresh swaps in GitHub's
 * copies by githubId; dropping them would blank them until then.
 */
export function withPendingCommentsSubmitted(state: AppState): AppState {
  return {
    ...state,
    comments: state.comments.map(c => c.status === "pending" ? { ...c, status: "synced" as const } : c),
  }
}

// ============================================================================
// File Review Status (Viewed/Reviewed)
// ============================================================================

/**
 * Check if a file has been marked as viewed
 */
export function isFileViewed(state: AppState, filename: string): boolean {
  return state.fileStatuses.get(filename)?.viewed ?? false
}

/**
 * Set the viewed status of a file with full status object
 */
export function setFileViewedStatus(state: AppState, status: FileReviewStatus): AppState {
  const newStatuses = new Map(state.fileStatuses)
  newStatuses.set(status.filename, status)
  
  return {
    ...state,
    fileStatuses: newStatuses,
    viewedStats: recomputeViewedStats(newStatuses, state.files, state.ignoredFiles),
  }
}

/**
 * Get review progress stats (uses cached viewedStats)
 */
export function getReviewProgress(state: AppState): { reviewed: number; total: number; outdated: number } {
  return {
    reviewed: state.viewedStats.viewed,
    total: state.viewedStats.total,
    outdated: state.viewedStats.outdated,
  }
}

/**
 * Load file statuses from storage data
 */
export function loadFileStatuses(state: AppState, statuses: FileReviewStatus[]): AppState {
  const loaded = new Map(state.fileStatuses)
  
  for (const status of statuses) {
    loaded.set(status.filename, status)
  }
  const newStatuses = markStaleFiles(loaded, state.allFiles)
  
  return {
    ...state,
    fileStatuses: newStatuses,
    viewedStats: recomputeViewedStats(newStatuses, state.files, state.ignoredFiles),
  }
}

/**
 * Update file statuses with a new map (e.g., after refresh)
 */
export function updateFileStatuses(state: AppState, statuses: Map<string, FileReviewStatus>): AppState {
  return {
    ...state,
    fileStatuses: statuses,
    viewedStats: recomputeViewedStats(statuses, state.files, state.ignoredFiles),
  }
}

/**
 * Recompute viewed stats from statuses and files.
 * Excludes ignored files from the total count.
 */
function recomputeViewedStats(
  statuses: Map<string, FileReviewStatus>,
  files: DiffFile[],
  ignoredFiles?: Set<string>
): ViewedStats {
  let total = 0
  let viewed = 0
  let outdated = 0
  
  for (const file of files) {
    // Skip ignored files from the count
    if (ignoredFiles?.has(file.filename)) continue
    
    total++
    const status = statuses.get(file.filename)
    if (status?.viewed) {
      viewed++
      if (status.isStale) {
        outdated++
      }
    }
  }
  
  return {
    total,
    viewed,
    outdated,
  }
}

// ============================================================================
// PR Info Panel State
// ============================================================================

/** Enter PR overview (spec 041). Its filter is in a factory of its own, which the caller clears. */
export function openPRInfoPanel(state: AppState): AppState {
  return enterPrView(state)
}

/**
 * Leave PR overview (spec 041). Returns to the diff view.
 */
export function closePRInfoPanel(state: AppState): AppState {
  return enterDiffView(state)
}

// ============================================================================
// Ignore Patterns State
// ============================================================================

/**
 * Open the inline comment overlay (spec 039) for a specific line/side.
 * Comments are derived live via `getInlineCommentOverlayComments` — we
 * only stash the anchor here.
 */
export function openInlineCommentOverlay(
  state: AppState,
  filename: string,
  line: number,
  side: "LEFT" | "RIGHT",
  mode: InlineCommentOverlayMode = "view",
  /** The block this was opened on, when it was more than one line. */
  startLine?: number,
  /** The root of the thread to answer, rather than starting one (spec 081). */
  replyTo?: string,
  /** What the anchor said about this line: whether GitHub could take it,
   *  and how the line read when the composer opened (spec 085); and the
   *  draft kept on it, which compose mode picks up (spec 061). */
  anchor?: { note?: boolean; anchorHash?: string; draft?: string },
): AppState {
  const nextState: AppState = {
    ...state,
    inlineCommentOverlay: {
      filter: "",
      filterInput: false,
      open: true,
      mode,
      filename,
      line,
      startLine: startLine && startLine < line ? startLine : undefined,
      replyTo,
      note: anchor?.note === true,
      anchorHash: anchor?.anchorHash,
      side,
      highlightedIndex: 0,
      // Opening straight into the composer picks up a draft left on this
      // line (spec 061); view mode has nothing to prefill.
      input: mode === "compose" ? anchor?.draft ?? "" : "",
      editingId: null,
      expanded: state.inlineCommentOverlay.expanded,
      // Fresh per-open expansion state — the user starts with everything
      // collapsed so the panel stays scannable.
      expandedThreadIds: new Set(),
      openShelves: new Set(),
    },
    // When opening from the diff, focus the panel so it's the active
    // surface — the user's intent is to interact with comments.
    focusedPanel: state.focusedPanel === "tree" ? state.focusedPanel : "comments",
  }
  // Highlight the thread anchored at (filename, line, side) when one
  // exists — so opening from a commented diff line lands on that thread
  // instead of the file's first one. Falls back to 0 (compose at a
  // freshly-anchored line, or no thread on this anchor yet).
  const onAnchor = (c: Comment) =>
    c.filename === filename && c.line === line && c.side === side && !c.inReplyTo && !c.shelf
  // A resolved thread is on its file's shelf, which opens for the line the reader asked about.
  const shelved = !getInlineCommentOverlayDisplayOrder(nextState).some(onAnchor) &&
    getInlineCommentOverlayComments(nextState).some(onAnchor)
  const shown: AppState = shelved
    ? { ...nextState, inlineCommentOverlay: { ...nextState.inlineCommentOverlay, openShelves: new Set([filename]) } }
    : nextState
  const anchorIdx = getInlineCommentOverlayDisplayOrder(shown).findIndex(onAnchor)
  return { ...shown, inlineCommentOverlay: { ...shown.inlineCommentOverlay, highlightedIndex: Math.max(0, anchorIdx) } }
}

/** Close the inline comment overlay. */
export function closeInlineCommentOverlay(state: AppState): AppState {
  return {
    ...state,
    inlineCommentOverlay: {
      ...state.inlineCommentOverlay,
      open: false,
      mode: "view",
      input: "",
      editingId: null,
      conversation: undefined,
      expandedThreadIds: new Set(),
      openShelves: new Set(),
    },
    // Hand focus back to the diff (or stay on tree). The panel can't
    // own focus while it's hidden.
    focusedPanel: state.focusedPanel === "comments" ? "diff" : state.focusedPanel,
  }
}

/**
 * Derive the panel's "current scope file": the user's selected file in
 * single-file view, or null in all-files view. Returning null lets the
 * caller decide between "show every comment" and "show nothing".
 */
export function getCommentsPanelScopeFilename(state: AppState): string | null {
  if (state.selectedFileIndex !== null) {
    return state.files[state.selectedFileIndex]?.filename ?? null
  }
  return null
}

/**
 * Derive the comments to show in the side panel — every comment in the
 * panel's current scope, ordered by source line so threads sit next to
 * the lines they comment on. Replies stay grouped with their roots
 * (the GitHub schema gives replies the same `line` as their root, so
 * the line-then-creation sort below keeps thread order intact).
 *
 * Scope follows the user's current file: single-file view → that file;
 * all-files view → every comment. Compose / edit modes share this list
 * — the composer is anchored at (filename, line, side) but the
 * surrounding panel still shows the file's whole conversation.
 *
 * `H` narrows this list, and only this list, to open threads: every panel
 * motion, the window and flash read it, so none of them can disagree about
 * what is shown.
 */
export function getInlineCommentOverlayComments(state: AppState): Comment[] {
  const { shown } = inlineCommentOverlayPool(state)
  return [...shown].sort((a, b) => {
    if (a.filename !== b.filename) return a.filename.localeCompare(b.filename)
    if (a.line !== b.line) return a.line - b.line
    return a.createdAt.localeCompare(b.createdAt)
  })
}

/**
 * How many threads the open-only toggle keeps out of the panel: counted
 * after scope and `/`, so the header never claims to hide what `/` already
 * dropped.
 */
export function getInlineCommentOverlayHiddenThreadCount(state: AppState): number {
  return inlineCommentOverlayPool(state).hiddenThreads
}

function inlineCommentOverlayPool(state: AppState): { shown: Comment[]; hiddenThreads: number } {
  if (!state.inlineCommentOverlay.open) return { shown: [], hiddenThreads: 0 }
  const scope = getCommentsPanelScopeFilename(state)
  // The PR's conversation belongs to no file, so only the all-files panel lists it (spec 119).
  const scoped = scope === null
    ? state.appMode === "pr" ? [...conversationEntries(state.prInfo), ...state.comments] : state.comments
    : state.comments.filter((c) => c.filename === scope)
  // `Ctrl-f` narrows on what the reader can see: who wrote it, what it says,
  // and which file it is on (spec 065). A reply that matches keeps its
  // thread — a comment without the exchange around it is unreadable.
  const needle = state.inlineCommentOverlay.filter.toLowerCase()
  const hit = (comment: Comment): boolean =>
    comment.author?.toLowerCase().includes(needle) === true ||
    comment.body.toLowerCase().includes(needle) ||
    comment.filename.toLowerCase().includes(needle)
  const matchedThreads = needle
    ? new Set(groupIntoThreads(scoped).filter((t) => t.comments.some(hit)).map((t) => t.id))
    : null
  const filtered = matchedThreads
    ? scoped.filter((c) => matchedThreads.has(c.inReplyTo ?? c.id))
    : scoped
  if (!state.threadPanelOpenOnly) return { shown: filtered, hiddenThreads: 0 }
  const closed = groupIntoThreads(filtered).filter((t) => t.resolved || t.outdated)
  if (closed.length === 0) return { shown: filtered, hiddenThreads: 0 }
  const closedIds = new Set(closed.flatMap((t) => t.comments.map((c) => c.id)))
  return { shown: filtered.filter((c) => !closedIds.has(c.id)), hiddenThreads: closed.length }
}

/** The folds the panel's order and its window are both built from. */
export function inlineCommentOverlayFolds(state: AppState): ThreadFolds {
  const { expandedThreadIds, openShelves } = state.inlineCommentOverlay
  return { toggledThreadIds: expandedThreadIds, openShelves }
}

/**
 * The navigable display order for the inline comment overlay's `j/k` and
 * for openOverlay's anchor → highlight matching. A collapsed thread is one
 * navigable item (its root); an expanded thread exposes every comment; a
 * file's shelf of resolved threads is one more, a stand-in marked `shelf`.
 * The panel draws from the same `panelItems`, so j/k never steps onto a
 * comment that is not drawn or past one that is.
 */
export function getInlineCommentOverlayDisplayOrder(state: AppState): Comment[] {
  const all = getInlineCommentOverlayComments(state)
  if (all.length === 0) return all
  return panelStops(panelItems(all, inlineCommentOverlayFolds(state)))
}

/**
 * Toggle a thread's "expanded" state in the inline comment overlay.
 * `za` folds/unfolds the thread. Resolved threads default to
 * collapsed (a one-line header); everything else defaults to expanded —
 * the set flips that default. Outdated threads use the same flag to reveal
 * the original `diffHunk`.
 */
/**
 * Open the thread a comment is in, if it is not open already.
 *
 * Arriving at a comment from somewhere else — the feed, the picker — and
 * finding its thread folded shut is arriving nowhere: a resolved thread
 * shows its root and nothing else, so the comment you asked for is the one
 * thing not on screen. `expandedThreadIds` flips the default rather than
 * setting it, so this asks whether the thread is collapsed and flips it
 * back rather than just adding the id.
 */
export function expandThreadFor(state: AppState, commentId: string): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state

  const thread = groupIntoThreads(getInlineCommentOverlayComments(state)).find((t) =>
    t.comments.some((c) => c.id === commentId)
  )
  if (!thread) return state
  // A resolved thread is on its file's shelf, which has to be open for it to be drawn at all.
  const openShelves = thread.resolved && !ov.openShelves.has(thread.filename)
    ? new Set([...ov.openShelves, thread.filename])
    : ov.openShelves
  if (!isThreadCollapsed(thread, ov.expandedThreadIds)) {
    return openShelves === ov.openShelves ? state : { ...state, inlineCommentOverlay: { ...ov, openShelves } }
  }

  // The set flips the default, so opening a collapsed thread means adding
  // its id when it is resolved and dropping it when the reader folded it.
  const next = new Set(ov.expandedThreadIds)
  if (next.has(thread.id)) next.delete(thread.id)
  else next.add(thread.id)
  return { ...state, inlineCommentOverlay: { ...ov, expandedThreadIds: next, openShelves } }
}

/**
 * Open or close a file's shelf of resolved threads. The highlight stays on
 * the shelf's row, which the threads it lists come and go under.
 */
export function toggleInlineCommentOverlayShelf(state: AppState, filename: string): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  const openShelves = new Set(ov.openShelves)
  if (!openShelves.delete(filename)) openShelves.add(filename)
  const next: AppState = { ...state, inlineCommentOverlay: { ...ov, openShelves } }
  const row = getInlineCommentOverlayDisplayOrder(next).findIndex((c) => c.id === shelfId(filename))
  return row === -1 ? next : { ...next, inlineCommentOverlay: { ...next.inlineCommentOverlay, highlightedIndex: row } }
}

export function toggleInlineCommentOverlayExpand(state: AppState, threadId: string): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  const next = new Set(ov.expandedThreadIds)
  if (next.has(threadId)) next.delete(threadId)
  else next.add(threadId)
  const nextState: AppState = {
    ...state,
    inlineCommentOverlay: { ...ov, expandedThreadIds: next },
  }
  // Keep the highlight on the toggled thread. Collapsing drops its replies
  // from the display order, so an index that pointed at a reply would
  // otherwise land on an unrelated later comment — snap to the root.
  const displayOrder = getInlineCommentOverlayDisplayOrder(nextState)
  const rootIdx = displayOrder.findIndex((c) => c.id === threadId)
  if (rootIdx === -1) return nextState
  return {
    ...nextState,
    inlineCommentOverlay: { ...nextState.inlineCommentOverlay, highlightedIndex: rootIdx },
  }
}

/**
 * Select a specific comment in the overlay — used after saving a draft so
 * the highlight lands on what was just written instead of staying where
 * the user happened to be. A reply inside a collapsed thread isn't in the
 * display order, so its thread root is selected instead: that's the row
 * actually on screen.
 */
export function highlightInlineComment(state: AppState, commentId: string): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state

  const derived = getInlineCommentOverlayDisplayOrder(state)
  let next = derived.findIndex((c) => c.id === commentId)
  if (next === -1) {
    const thread = groupIntoThreads(getInlineCommentOverlayComments(state)).find((t) =>
      t.comments.some((c) => c.id === commentId)
    )
    const rootId = thread?.comments[0]?.id
    if (rootId) next = derived.findIndex((c) => c.id === rootId)
    // A thread on a closed shelf has no row of its own; the shelf's is the nearest drawn.
    if (next === -1 && thread) next = derived.findIndex((c) => c.id === shelfId(thread.filename))
  }
  if (next === -1) return state

  return {
    ...state,
    inlineCommentOverlay: { ...ov, highlightedIndex: next },
  }
}

/**
 * Move the highlighted comment in the overlay by delta, clamped against
 * the current derived comment list.
 */
export function moveInlineCommentOverlayHighlight(state: AppState, delta: number): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  const derived = getInlineCommentOverlayDisplayOrder(state)
  if (derived.length === 0) return state
  const next = Math.max(0, Math.min(derived.length - 1, ov.highlightedIndex + delta))
  if (next === ov.highlightedIndex) return state
  return {
    ...state,
    inlineCommentOverlay: { ...ov, highlightedIndex: next },
  }
}

/**
 * Switch the overlay into compose mode (replying or new comment). A draft
 * abandoned on this line comes back rather than being lost, so callers pass
 * it as the prefill when they have nothing else (spec 061).
 */
export function startInlineCompose(
  state: AppState,
  prefill: string = "",
  options: { replyTo?: string; conversation?: boolean } = {},
): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  return {
    ...state,
    inlineCommentOverlay: {
      ...ov,
      mode: "compose",
      input: prefill,
      editingId: null,
      replyTo: options.replyTo,
      conversation: options.conversation,
    },
  }
}

/**
 * Switch the overlay into edit mode for a specific comment. A rewrite
 * abandoned on this comment wins over its body, so callers pass that as the
 * prefill when there is one (spec 061).
 */
export function startInlineEdit(
  state: AppState,
  commentId: string,
  prefill: string,
  options: { conversation?: boolean } = {},
): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  return {
    ...state,
    inlineCommentOverlay: {
      ...ov,
      mode: "edit",
      input: prefill,
      editingId: commentId,
      conversation: options.conversation,
    },
  }
}

/**
 * Drop back to view mode without submitting; clears the draft.
 */
export function cancelInlineComposer(state: AppState): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  return {
    ...state,
    inlineCommentOverlay: {
      ...ov,
      mode: "view",
      input: "",
      editingId: null,
      conversation: undefined,
    },
  }
}

/**
 * Replace the composer draft (used as the user types).
 */
export function setInlineCommentInput(state: AppState, input: string): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  return {
    ...state,
    inlineCommentOverlay: { ...ov, input },
  }
}

/**
 * Show only open threads in the panel, or everything again. The highlight
 * follows the comment it was on when that comment is still shown, so the
 * toggle never moves the reader off what they were reading.
 */
export function toggleThreadPanelOpenOnly(state: AppState): AppState {
  const ov = state.inlineCommentOverlay
  const before = getInlineCommentOverlayDisplayOrder(state)[ov.highlightedIndex]
  const next: AppState = { ...state, threadPanelOpenOnly: !state.threadPanelOpenOnly }
  if (!ov.open) return next
  const order = getInlineCommentOverlayDisplayOrder(next)
  const kept = before ? order.findIndex((c) => c.id === before.id) : -1
  const highlightedIndex = kept >= 0
    ? kept
    : Math.max(0, Math.min(order.length - 1, ov.highlightedIndex))
  return { ...next, inlineCommentOverlay: { ...ov, highlightedIndex } }
}

/** After the panel's comments changed under it: the highlight keeps its index, clamped. */
function clampInlineCommentOverlayHighlight(state: AppState): AppState {
  const ov = state.inlineCommentOverlay
  if (!ov.open) return state
  const order = getInlineCommentOverlayDisplayOrder(state)
  const highlightedIndex = Math.min(ov.highlightedIndex, Math.max(0, order.length - 1))
  return highlightedIndex === ov.highlightedIndex
    ? state
    : { ...state, inlineCommentOverlay: { ...ov, highlightedIndex } }
}

/**
 * Keep `filename` in the tree while viewed files are hidden. The highlight
 * stays on the path it was on, so a row coming or going above it never
 * moves it onto a neighbour; when that path itself is gone it clamps.
 */
export function keepTreeFile(state: AppState, filename: string | null): AppState {
  if (state.treeKeptFile === filename) return state
  return withTreeHighlightKept(state, { ...state, treeKeptFile: filename })
}

/** Hide viewed files from the tree, or show them again, keeping `readerFile` and the highlight's row. */
export function toggleTreeUnviewedOnly(state: AppState, readerFile: string | null): AppState {
  const treeUnviewedOnly = !state.treeUnviewedOnly
  return withTreeHighlightKept(state, {
    ...state,
    treeUnviewedOnly,
    treeKeptFile: treeUnviewedOnly ? readerFile : null,
  })
}

function withTreeHighlightKept(before: AppState, after: AppState): AppState {
  const path = treeRowsOf(before)[before.treeHighlightIndex]?.node.path
  const rows = treeRowsOf(after)
  const found = path === undefined ? -1 : rows.findIndex((item) => item.node.path === path)
  const treeHighlightIndex = found >= 0 ? found : Math.max(0, Math.min(before.treeHighlightIndex, rows.length - 1))
  return treeHighlightIndex === after.treeHighlightIndex ? after : { ...after, treeHighlightIndex }
}

/**
 * Toggle visibility of hidden (ignored) files in the file tree
 */
export function toggleShowHiddenFiles(state: AppState): AppState {
  return {
    ...state,
    showHiddenFiles: !state.showHiddenFiles,
  }
}

/**
 * Set the viewing commit and swap files/fileTree accordingly.
 * When switching to a specific commit, files/fileTree come from its cached diff.
 * When switching to null (all commits), restore allFiles/allFileTree.
 */
export function setViewingCommit(
  state: AppState,
  commitSha: string | null,
  scope: readonly string[] | null | undefined,
  cached: CommitDiff | null,
): AppState {
  if (commitSha === null) {
    // Restore full PR diff
    return {
      ...state,
      viewingCommit: null,
      viewingCommitScope: null,
      files: state.allFiles,
      fileTree: state.allFileTree,
      selectedFileIndex: null,
    }
  }

  // Switch to a specific commit's diff
  if (!cached) return state  // Should not happen — caller caches first

  return {
    ...state,
    viewingCommit: commitSha,
    viewingCommitScope: scope && scope.length > 1 ? [...scope] : null,
    files: cached.files,
    fileTree: cached.fileTree,
    selectedFileIndex: null,
  }
}

// ============================================================================
// Reactions (spec 042)
// ============================================================================

/**
 * Apply a reaction toggle to a target, optimistically or to reflect a
 * server response. The toggle handler calls this twice: first optimistically
 * with `wasReacted` = the *previous* viewerHasReacted value, then again (to
 * invert) if the network call fails.
 *
 * `reactionId` is only meaningful when adding — carry it into state so a
 * subsequent remove doesn't need an extra GET to find the viewer's reaction
 * id.
 */
export function applyReactionToggle(
  state: AppState,
  target: ReactionTarget,
  content: ReactionContent,
  nextReacted: boolean,
  reactionId: number | undefined,
): AppState {
  const mutate = (existing: ReactionSummary[] | undefined): ReactionSummary[] => {
    const list = existing ? [...existing] : []
    const idx = list.findIndex(r => r.content === content)
    if (idx === -1) {
      // No existing entry — add one if we're transitioning to "reacted".
      if (!nextReacted) return list
      list.push({ content, count: 1, viewerHasReacted: true, viewerReactionId: reactionId })
      return list
    }
    const cur = list[idx]!
    const wasReacted = cur.viewerHasReacted
    if (wasReacted === nextReacted) {
      // No change in viewer state; still honor an incoming reactionId so
      // a remove after the add has it cached.
      if (reactionId !== undefined) {
        list[idx] = { ...cur, viewerReactionId: reactionId }
      }
      return list
    }
    const delta = nextReacted ? 1 : -1
    const nextCount = Math.max(0, cur.count + delta)
    if (nextCount === 0 && !nextReacted) {
      list.splice(idx, 1)
      return list
    }
    list[idx] = {
      ...cur,
      count: nextCount,
      viewerHasReacted: nextReacted,
      viewerReactionId: nextReacted ? reactionId : undefined,
    }
    return list
  }

  switch (target.kind) {
    case "review-comment": {
      // The inline overlay derives its comments live from state.comments
      // via getInlineCommentOverlayComments, so updating comments here is
      // enough — the thread panel's reaction row re-renders from the same source.
      const comments = state.comments.map(c =>
        c.githubId === target.githubId ? { ...c, reactions: mutate(c.reactions) } : c
      )
      return { ...state, comments }
    }
    case "issue-comment": {
      if (!state.prInfo?.conversationComments) return state
      const next = state.prInfo.conversationComments.map(c =>
        c.id === target.githubId ? { ...c, reactions: mutate(c.reactions) } : c
      )
      return { ...state, prInfo: { ...state.prInfo, conversationComments: next } }
    }
    case "review": {
      if (!state.prInfo?.reviews) return state
      const next = state.prInfo.reviews.map(r =>
        r.databaseId === target.reviewId ? { ...r, reactions: mutate(r.reactions) } : r
      )
      return { ...state, prInfo: { ...state.prInfo, reviews: next } }
    }
    case "issue": {
      if (!state.prInfo) return state
      return {
        ...state,
        prInfo: { ...state.prInfo, bodyReactions: mutate(state.prInfo.bodyReactions) },
      }
    }
    // Kept with its thread (features/agent-threads/compose.ts), never in AppState.
    case "agent-message":
      return state
  }
}

/**
 * Look up the current reaction list for a target (so the submenu can
 * render counts + "you reacted" tags). Returns [] when the target can't
 * be found (stale after a refresh race, for example).
 */
export function getReactionsForTarget(state: AppState, target: ReactionTarget): ReactionSummary[] {
  switch (target.kind) {
    case "review-comment": {
      const comment = state.comments.find(c => c.githubId === target.githubId)
      return comment?.reactions ?? []
    }
    case "issue-comment": {
      const c = state.prInfo?.conversationComments?.find(c => c.id === target.githubId)
      return c?.reactions ?? []
    }
    case "review": {
      const r = state.prInfo?.reviews?.find(r => r.databaseId === target.reviewId)
      return r?.reactions ?? []
    }
    case "issue":
      return state.prInfo?.bodyReactions ?? []
    case "agent-message":
      return target.reactions
  }
}
