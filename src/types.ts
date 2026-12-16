/**
 * GitHub reaction content values (spec 042).
 */
export const REACTION_CONTENT = [
  "+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes",
] as const
export type ReactionContent = typeof REACTION_CONTENT[number]

/**
 * Display metadata for each reaction. The label is what the command-palette
 * submenu matches against for fuzzy search, so "rocket" matches 🚀,
 * "thumbs" matches 👍/👎, etc.
 */
export const REACTION_META: Record<ReactionContent, { emoji: string; label: string }> = {
  "+1":     { emoji: "👍", label: "Thumbs up" },
  "-1":     { emoji: "👎", label: "Thumbs down" },
  laugh:    { emoji: "😄", label: "Laugh" },
  confused: { emoji: "😕", label: "Confused" },
  heart:    { emoji: "❤️",  label: "Heart" },
  hooray:   { emoji: "🎉", label: "Hooray" },
  rocket:   { emoji: "🚀", label: "Rocket" },
  eyes:     { emoji: "👀", label: "Eyes" },
}

/**
 * Aggregated reaction state for a single content value on a single reactable
 * item. `viewerReactionId` is only populated after an add through riff —
 * GraphQL's `reactionGroups` gives us `viewerHasReacted` but not the
 * per-reaction REST id. Without it, the remove path has to do a lookup
 * (spec 042).
 */
export interface ReactionSummary {
  content: ReactionContent
  count: number
  viewerHasReacted: boolean
  viewerReactionId?: number
}

/**
 * Identifies which GitHub entity a reaction targets. The action menu's
 * "React…" submenu carries this so the toggle handler knows which REST
 * endpoint to hit.
 */
export type ReactionTarget =
  | { kind: "review-comment"; githubId: number }
  | { kind: "issue-comment"; githubId: number }
  | { kind: "review"; reviewId: number; prNumber: number }
  | { kind: "issue"; prNumber: number }
  /**
   * A message in an agent thread (spec 121), which never goes to GitHub.
   * Agent threads live outside AppState, so the target carries the
   * message's reactions as they were when the picker opened; picking one
   * closes the picker, so they never go stale on screen.
   */
  | { kind: "agent-message"; threadId: string; index: number; author: string; reactions: ReactionSummary[] }

/**
 * A comment on a specific line in a diff.
 * Stored as individual markdown files with YAML frontmatter.
 */
export interface Comment {
  id: string
  filename: string
  line: number // Line number in the new file (right side) — the last of the range
  /** First line of a multi-line comment; unset for a single-line one
   *  (spec 076). Always on the same side as `line`, and <= it. */
  startLine?: number
  side: "LEFT" | "RIGHT" // Which side of the diff
  body: string
  createdAt: string
  status: "local" | "pending" | "synced"

  /** Not a comment: the thread panel's stop on a file's shelf of resolved
   *  threads, which j/k land on as they do on a comment. Made by the
   *  panel's order (`panelItems`) and never stored. */
  shelf?: { resolved: number }

  /** A note is a comment on code no diff is showing — written in file mode
   *  or from an editor — and GitHub cannot anchor one, so it never leaves
   *  the machine. Stored rather than worked out, because
   *  `publishableLocalComments` reads the comment and nothing else (spec
   *  085). Absent means an ordinary review comment.
   *
   *  An agent comment belongs to a thread with riff's agent or opencode
   *  (spec 121): a conversation about the code, not review material, so it
   *  never leaves the machine either. */
  kind?: "note" | "agent"
  /** A hash of the anchored line as it read when the comment was written.
   *  Nothing outdates a note the way GitHub outdates a review comment, so
   *  this is what says the line moved (spec 083). */
  anchorHash?: string
  /** Where an agent thread's line went once the file changed under it,
   *  on the root only (spec 121). Its `line` is already the new one. */
  agentPlacement?: AnchorPlacement

  // Link to specific revision
  commit?: string // Git commit hash or jj change ID

  // Code context - the diff hunk or line the comment refers to
  diffHunk?: string // Diff context from GitHub (or extracted locally)

  // GitHub sync (populated after submission or fetch)
  githubId?: number
  githubUrl?: string
  githubThreadId?: string // GitHub's node_id for the review thread (for GraphQL API)
  githubReviewId?: number // The pull_request_review_id that this comment belongs to
  isThreadResolved?: boolean // Thread resolution state (only on root comments)
  // Thread is outdated on GitHub — its anchor lines no longer match the
  // current PR head. Only set on root comments; replies inherit via the
  // surrounding Thread.
  outdated?: boolean
  /** Why GitHub hid ("minimized") this comment: `outdated`, `resolved`,
   *  `duplicate`… The web folds a thread whose first comment is hidden away
   *  with the resolved ones, so riff counts it closed whatever
   *  `isThreadResolved` says; that flag stays GitHub's own, which merging
   *  goes by. */
  hidden?: string
  author?: string // GitHub username (for others' comments)
  inReplyTo?: string // Parent comment ID for threads

  // Reactions (spec 042). Populated from GraphQL `reactionGroups` on PR load
  // and updated optimistically during toggles. Undefined/empty = no reactions.
  reactions?: ReactionSummary[]
  /** On an agent message: opencode's 👀 ✅ ❌ as their emoji (spec 121), which no picker toggles. */
  agentReactions?: string[]

  // Local edits to synced comments (body differs from what's on GitHub)
  // When set, this is the edited version; body contains the original GitHub version
  localEdit?: string

  /** Set on a thread panel entry that stands for the PR's conversation
   *  rather than a comment on code (spec 119). Such an entry is built from
   *  the PR info for the panel and never stored. */
  conversation?: ConversationRef
}

/**
 * An anchor the file no longer has where it was written: found further
 * up or down (`moved`, from the line it was stored on), its lines replaced
 * by others it now sits on (`changed`), or deleted (`lost`).
 */
export type AnchorPlacement = { kind: "moved" | "changed"; fromLine: number; fromStartLine?: number } | { kind: "lost" }

export type ConversationRef =
  | { kind: "comment"; githubId: number }
  | { kind: "review"; reviewId: number | undefined; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" }

/**
 * A review session - metadata only, comments stored as separate files.
 */
export interface ReviewSession {
  id: string
  source: string // "local", "branch:main", "gh:owner/repo#123"
  createdAt: string
  updatedAt: string

  // GitHub-specific (only for PR sessions)
  prNumber?: number
  owner?: string
  repo?: string
  reviewMode?: "single" | "review"
  pendingReviewId?: string
}

/**
 * Create a new comment
 */
export function createComment(
  filename: string,
  line: number,
  body: string,
  side: "LEFT" | "RIGHT" = "RIGHT",
  author?: string
): Comment {
  return {
    id: crypto.randomUUID(),
    filename,
    line,
    side,
    body,
    createdAt: new Date().toISOString(),
    status: "local",
    author,
  }
}

/**
 * Create a new review session
 */
export function createSession(source: string): ReviewSession {
  return {
    id: crypto.randomUUID(),
    source,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

/**
 * App mode - local diff or PR review
 */
export type AppMode = "local" | "pr"

/**
 * File review status - tracks whether a file has been viewed/reviewed
 * Extended with GitHub sync and change detection capabilities
 */
export interface FileReviewStatus {
  filename: string
  viewed: boolean
  viewedAt?: string           // ISO timestamp when marked viewed
  viewedAtCommit?: string     // Commit SHA when marked viewed
  
  viewedDiffHash?: string     // diffHash of the file's patch when marked viewed

  // Change detection (markStaleFiles, mergeGitHubViewedStates)
  isStale?: boolean           // True if file changed since viewed
  
  // GitHub sync
  githubSynced?: boolean      // True if synced to GitHub
  syncedAt?: string           // When last synced to GitHub
}

/**
 * Viewed status statistics
 */
export interface ViewedStats {
  total: number
  viewed: number
  outdated: number            // Viewed but changed since
}
