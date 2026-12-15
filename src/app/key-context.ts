/**
 * The app as every keymap layer sees it: each layer's deps are built from
 * this context (ADR-002).
 */

import type { TextareaRenderable } from "@opentui/core"
import type { ComposerHandle } from "./island-composer"
import type { AppState } from "../state"
import type { VimCursorState } from "../vim-diff/types"
import type { DiffLineMapping } from "../vim-diff/line-mapping"
import type { SearchState } from "../vim-diff/search-state"
import type { FlashState } from "../vim-diff/flash-state"
import type { VimMotionHandler } from "../vim-diff/motion-handler"
import type { SearchHandler } from "../vim-diff/search-handler"
import type { FlashHandler } from "../vim-diff/flash-handler"
import type { CommentScope } from "../diff-rows/comment-scope"
import type { DiffViewport } from "./diff-viewport"
import type { ChatState } from "../features/chat/state"
import type { ChatAtPicker } from "../features/chat/at-picker"
import type { ChatColumnState } from "../features/chat/column-state"
import type { AgentThreadsState } from "../features/agent-threads/state"
import type { EditsState } from "../features/edits/state"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import type { SaveAgentOpenOnly } from "../features/agent-threads/panel-filters"
import type { HelpState } from "../features/help/state"
import type { ConfirmState } from "../features/confirm/state"
import type { PreviewDeploys } from "../features/preview-deploys"
import type { JumpListState } from "../features/jumplist/state"
import type { SyncPreviewState } from "../features/sync-preview/state"
import type { ApplyEditsContext } from "../features/edits/apply-handler"
import type { ReviewPreviewState } from "../features/review-preview/state"
import type { FilePickerState } from "../features/file-picker/state"
import type { CommentsPickerState } from "../features/comments-picker/state"
import type { OccurrencePickerState } from "../features/occurrence-picker/state"
import type { MarksPickerState } from "../features/marks/picker-state"
import type { SessionPickerState } from "../features/agent-threads/session-picker-state"
import type { CommitPickerState } from "../features/commit-picker/state"
import type { ActionMenuState } from "../features/action-menu/state"
import type { LinePeekState } from "../features/line-peek/state"
import type { BlamePeekState } from "../features/blame/peek-state"
import type { BlameColumnsState } from "../features/blame/column-state"
import type { MentionsState } from "../features/mentions/state"
import type { CommentDraftsState } from "../features/inline-comment-overlay/drafts-state"
import type { ComposerPickersState } from "../features/inline-comment-overlay/composer-pickers-state"
import type { CodePeekState } from "../features/inline-comment-overlay/code-peek-state"
import type { PRInfoPanelClass } from "../components"
import type { FileTreeIsland } from "./file-tree"
import type { ThreadPanelLayout } from "../features/inline-comment-overlay/motions"

import type * as prInfoPanelFeature from "../features/pr-info-panel"
import type * as syncPreview from "../features/sync-preview"
import type * as reviewPreview from "../features/review-preview"
import type * as feed from "../features/feed"
import type { VisitState } from "../features/visit/state"
import type * as folds from "../features/folds"
import type * as fileNavigation from "../features/file-navigation"
import type * as commentsFeature from "../features/comments"
import type * as externalTools from "../features/external-tools"
import type * as prOperations from "../features/pr-operations"
import type * as threadMotion from "../features/thread-motion"
import type * as marks from "../features/marks"
import type { BlameDeps } from "../features/blame/keys"
import type { Comment, ReactionTarget } from "../types"
import type { ComposerOutcome } from "../features/inline-comment-overlay/composer-keys"
import type { ConversationGitHub } from "../features/inline-comment-overlay/conversation-send"
import type { LinkTarget } from "../features/deep-link/parse"
import type { ToastState } from "../features/toast/state"
import type { PrCommentInputState } from "../features/pr-info-panel/comment-input-state"
import type { PrInfoFilterState } from "../features/pr-info-panel/filter-state"
import type { DiffOptionsState } from "../features/diff-view/options-state"
import type { BlockFoldsState } from "../features/folds/block-folds-state"
import type { FileFoldsState } from "../features/folds/file-folds-state"
import type { RenderedMarkdownState } from "../features/rendered-markdown/state"
import type { NestedDiffState } from "../features/nested-diff/state"
import type { StructuralDiffState } from "../features/structural-diff/state"
import type { FileContentState } from "../features/file-content/state"

export interface AppKeyContext {
  // State access
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  // Vim state
  getVimState: () => VimCursorState
  setVimState: (s: VimCursorState) => void
  // Line mapping
  getLineMapping: () => DiffLineMapping
  getCommentScope: () => CommentScope
  rebuildLineMapping: () => void
  getPane: () => "left" | "right" | null
  setPane: (pane: "left" | "right") => void
  // Search state
  getSearchState: () => SearchState
  // Flash jump state (spec 022)
  getFlashState: () => FlashState
  // UI
  renderer: { height: number; width: number }
  cursorView: DiffViewport
  fileTreePanel: FileTreeIsland
  threadPanelLayout: () => ThreadPanelLayout | null
  getPrInfoPanel: () => PRInfoPanelClass | null
  // Vim handlers
  vimHandler: VimMotionHandler
  searchHandler: SearchHandler
  flashHandler: FlashHandler
  // Helpers
  render: () => void
  toast: Pick<ToastState, "current" | "show" | "clear">
  quit: () => void
  ensureCursorVisible: () => void
  /** `\`: side by side where it fits, unified otherwise. */
  toggleSplitView: () => void
  updateFileTreePanel: () => void
  handleExpandDivider: () => Promise<boolean>
  handleYank: (options: { raw: boolean }) => void
  handleCopyCommentLink: (comment?: Comment | null) => Promise<void>
  executeAction: (id: string) => void
  /** `H` in the thread panel: open threads only, saved with the review. */
  toggleOpenThreadsOnly: () => void
  /** `H` in the file tree: unviewed files only, saved with the review. */
  toggleUnviewedFilesOnly: () => void
  /** Toggle a reaction on a target — fired when the user presses Enter
   *  on a React… submenu row (spec 042). */
  onToggleReaction: (target: ReactionTarget, rowId: string) => void
  /** What React… acts on: whatever has focus now (reactionTargetOf). */
  reactionTarget: () => ReactionTarget | null
  // Commit selection handler
  /** Scope the diff to a commit — and, when named, scroll to one of its files. */
  onCommitSelected: (sha: string | null, filename?: string, scope?: readonly string[] | null) => void
  /** Load the pull request the branch already has and read it as one
   *  (spec 095). Only meaningful in local mode with a `branchPr`. */
  openBranchPr: (view: "state" | "feed") => void
  // Feature contexts (passed through for delegation)
  foldsContext: folds.FoldsContext
  fileNavContext: fileNavigation.FileNavigationContext
  commentsContext: commentsFeature.CommentsContext
  externalToolsContext: externalTools.ExternalToolsContext
  prOperationsContext: prOperations.PrOperationsContext
  refreshContext: { handleRefresh: () => Promise<void> }
  /** Loading the feed's own data (spec 070). */
  feedLoadContext: feed.FeedLoadContext
  reviewPreviewOpenContext: reviewPreview.ReviewPreviewOpenContext
  /** Read from the textarea, not the factory's `body`: that mirror
   *  is updated asynchronously and can lag the last keystroke. */
  readReviewSummary: () => string
  /** The comment composer's textarea, which the overlay's keys read and fill. */
  composer: ComposerHandle
  syncPreviewOpenContext: syncPreview.SyncPreviewOpenContext
  /** Applying the pending edits from the sync preview (spec 122); absent where nothing loads edits. */
  applyEditsContext?: ApplyEditsContext
  prInfoPanelOpenContext: prInfoPanelFeature.PRInfoPanelOpenContext
  threadMotionContext: threadMotion.ThreadMotionContext
  marksContext: marks.MarksContext
  /** `gB`'s blame source and the browser and clipboard its peek hands off to (spec 103). */
  blame: BlameDeps
  /** The chat column's conversation, whether the column is open, and its input (spec 102). */
  chat: { state: ChatState; column: ChatColumnState; input: () => TextareaRenderable | null; atPicker: ChatAtPicker }
  /** The PR's agent threads and their panel (spec 121); absent where nothing mounts the panel. */
  agentThreads?: AgentThreadsState
  /** The review's edits made from riff (spec 122); absent where nothing loads them. */
  edits?: EditsState
  /** Deletes an edit from the review's store, ahead of dropping it from `edits` (spec 122). */
  deleteEdit?: (id: string) => Promise<void>
  /** The agent panel's own textarea, which its composer keys read (spec 121). */
  agentComposer?: ComposerHandle
  /** Scrolls the agent panel a row within the highlighted message, while it runs past that edge. */
  agentPanelScroll?: (delta: 1 | -1) => boolean
  /** Who answers a message sent in an agent thread; nobody where it is absent. */
  agentDispatch?: AgentThreadDispatch
  /** Where the agent panel's `H` is kept with the review; for the session alone where it is absent. */
  savePanelFilters?: SaveAgentOpenOnly
  /** The help overlay's state, the same instance the frame pass reads. */
  help: HelpState
  /** The confirm dialog's state, the same instance the frame pass reads. */
  confirm: ConfirmState
  /** Deploying a preview on demand and following its build (spec 113). */
  previewDeploys: PreviewDeploys
  /** The sync preview's state, the same instance the frame pass reads. */
  syncPreview: SyncPreviewState
  /** Submit Review's state, the same instance the frame pass reads. */
  reviewPreview: ReviewPreviewState
  /** The file picker's state, the same instance the frame pass reads. */
  filePicker: FilePickerState
  /** The comments picker's state, the same instance the frame pass reads. */
  commentsPicker: CommentsPickerState
  /** The occurrence picker's state, the same instance the frame pass reads. */
  occurrencePicker: OccurrencePickerState
  /** The marks picker's state, the same instance the frame pass reads. */
  marksPicker: MarksPickerState
  /** The global marks, the same instance the frame pass reads and marksContext writes. */
  marks: marks.GlobalMarksState
  /** The commit picker's state, the same instance the frame pass reads. */
  commitPicker: CommitPickerState
  /** The command palette's state, the same instance the frame pass reads. */
  actionMenu: ActionMenuState
  /** Which opencode session `/opencode` goes to (spec 121); absent where riff never asks. */
  sessionPicker?: SessionPickerState
  /** The line peek's state, the same instance the frame pass reads. */
  linePeek: LinePeekState
  /** The blame peek's state, the same instance the frame pass reads. */
  blamePeek: BlamePeekState
  /** The `gb` blame columns, the same instance the diff passes read. */
  blameColumns: BlameColumnsState
  /** The @mention pool, the same instance the frame pass reads. */
  mentions: MentionsState
  /** The comment composer's kept drafts, the same instance the frame pass reads. */
  commentDrafts: CommentDraftsState
  /** The comment composer's @mention and :emoji pickers, the same instance the frame pass reads. */
  composerPickers: ComposerPickersState
  /** The thread panel's code peek, the same instance the frame pass reads. */
  codePeek: CodePeekState
  /** The PR overview's comment prompt, the same instance the frame pass reads. */
  prCommentInput: PrCommentInputState
  /** The PR overview's filter, the same instance the frame pass reads. */
  prInfoFilter: PrInfoFilterState
  /** The diff's wrap, split and table alignment, the same instance the diff views read. */
  diffOptions: DiffOptionsState
  /** The folded fenced blocks, the same instance the line mapping reads. */
  blockFolds: BlockFoldsState
  /** The folded files of the all-files diff, the same instance the line mapping reads. */
  fileFolds: FileFoldsState
  /** The markdown files drawn rendered, the same instance the line mapping reads (spec 111). */
  renderedMarkdown: RenderedMarkdownState
  /** The nested files shown raw, the same instance the line mapping reads (spec 116). */
  nestedDiff: NestedDiffState
  /** Whether files show as difftastic aligns them, and its answers (spec 120). */
  structuralDiff: StructuralDiffState
  /** Both versions of each loaded file, the same instance the line mapping reads. */
  fileContent: Pick<FileContentState, "entry" | "generation">
  /** Fetch a file's versions into fileContent; settles once they are there. */
  loadFileContent: (filename: string) => Promise<void>
  /** The activity feed's state, the same instance the frame pass reads. */
  activityFeed: feed.ActivityFeedState
  /** The last visit's watermark and what this session has seen, the same instance the frame pass reads. */
  visit: VisitState
  /** The jumplist Ctrl-o and Ctrl-i walk, the same instance the jump recording pushes to. */
  jumpList: JumpListState
  /** How the thread panel's composer closed, for a proposal of the agent's that is open in it. */
  composerSettled?: (outcome: ComposerOutcome) => void
  /** Go where a PR link to this target would go: the overview, on a comment or a review (spec 115). */
  followLinkTarget?: (target: LinkTarget) => void
  /** Where the PR's conversation is sent; gh unless a test stands in for it (spec 119). */
  conversationGitHub?: ConversationGitHub
}
