/**
 * Comment handlers (add, edit, submit)
 *
 * Handles creating and submitting comments in both local and PR mode.
 */

import type { AppState } from "../../state"
import type { Comment, FileReviewStatus } from "../../types"
import type { VimCursorState } from "../../vim-diff/types"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import { scopeAnchors, type CommentScope } from "../../diff-rows/comment-scope"
import type { ValidatedComment } from "../../components/review-preview-model"
import type { SubmitResult } from "../../providers/github/mutations"
import {
  addComment,
  deleteComment,
} from "../../state"
import type { ConfirmState } from "../confirm/state"
import { createComment } from "../../types"
import { saveComment, deleteCommentFile, clearLocalComments } from "../../storage/comments"
import { isAgentComment, isLocallyResolved, publishableLocalComments } from "../../utils/publishable"
import { openCommentEditor } from "../../utils/editor/spawn"
import { parseEditorOutput } from "../../utils/editor/comment-template"
import { diffHunkAt } from "../../utils/diff-hunk"
import { threadComments } from "../../utils/threads"
import { exitVisualMode, isVisualMode } from "../../vim-diff/cursor-state"
import {
  submitSingleComment,
  submitReply,
  updateComment,
  deleteGitHubComment,
} from "../../providers/github/mutations"
import { commentRange } from "../../providers/github/review"
import { getCurrentUser } from "../../providers/github/exec"
import { getPrHeadSha } from "../../providers/github/content"
import type { ToastState } from "../toast/state"

export interface CommentsContext {
  // State access
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  // Vim state
  getVimState: () => VimCursorState
  setVimState: (state: VimCursorState) => void
  // Line mapping
  getLineMapping: () => DiffLineMapping
  /** The lines the cursor or the selection covers, and in split view the pane they are read from. */
  getCommentScope: () => CommentScope
  // Render
  render: () => void
  toast: Pick<ToastState, "show" | "clear">
  // Renderer control
  suspendRenderer: () => void
  resumeRenderer: () => void
  // Cached current user (for faster comment creation)
  getCachedCurrentUser: () => string | null
  setCachedCurrentUser: (user: string) => void
  confirm: Pick<ConfirmState, "show" | "close">
  openEditor?: typeof openCommentEditor
  persist?: typeof persistComment
}

/**
 * Validate comments for GitHub submission.
 * Checks if the comment's file/line exists in the current diff.
 */
export function validateCommentsForSubmit(
  comments: Comment[],
  files: AppState["files"]
): ValidatedComment[] {
  return comments.map((comment) => {
    // Check if file exists in the diff
    const file = files.find((f) => f.filename === comment.filename)
    if (!file) {
      return { comment, valid: false, reason: "file not in diff" }
    }

    // For now, if the file exists and we have a line number, assume valid
    // (The line was validated when the comment was created via isCommentable)
    // TODO: Could add more granular validation by checking if line is in a hunk
    return { comment, valid: true }
  })
}

/**
 * Save a comment to disk
 */
export async function persistComment(comment: Comment, source: string): Promise<void> {
  await saveComment(comment, source)
}

/**
 * Handle adding a comment on current line or selection
 */
export async function handleAddComment(
  ctx: CommentsContext,
  /** `replyTo`: the root of the thread a reply answers; without it, this starts a thread of its own (spec 081). */
  options: { replyTo?: string } = {},
): Promise<void> {
  const state = ctx.getState()
  if (state.files.length === 0) return

  const lineMapping = ctx.getLineMapping()
  const scope = ctx.getCommentScope()

  // Find the first commentable line in the range
  const anchor = scopeAnchors(lineMapping, scope)[0]

  // No anchor means no line under the cursor — a header, a divider, the gap
  // between files. A line GitHub cannot take is still a line (spec 085).
  if (!anchor) return

  // Find the file
  const file = state.files.find((f) => f.filename === anchor!.filename)
  if (!file) return

  // A reply is handed the thread it answers alone: a line can hold several,
  // and the editor lets every comment it shows be rewritten.
  const thread = options.replyTo
    ? threadComments(state.comments, options.replyTo)
    : state.comments.filter(
        (c) => c.filename === anchor!.filename && c.line === anchor!.line && c.side === anchor!.side
      )

  // Build diff context from the selection range
  const contextLines: string[] = []
  for (const i of scope.lines) {
    const line = lineMapping.getLine(i)
    if (line && lineMapping.isCommentable(i)) {
      contextLines.push(line.rawLine)
    }
  }

  // Suspend TUI immediately for fast response
  ctx.suspendRenderer()

  // Get current username (GitHub username for PR mode, @you for local)
  // Use cached value if available, otherwise fall back to @you
  // We don't make a network call here to keep the editor opening instant
  // The actual username will be fetched when submitting the comment
  const username = (state.appMode === "pr" && ctx.getCachedCurrentUser()) || "@you"
  // Another review can open while the editor is up; what was written belongs to this one.
  const source = state.source
  let saved = 0
  const persist = async (comment: Comment) => {
    await (ctx.persist ?? persistComment)(comment, source)
    saved++
  }
  const stillOpen = () => ctx.getState().source === source

  try {
    const rawContent = await (ctx.openEditor ?? openCommentEditor)({
      diffContent: contextLines.length > 0 ? contextLines.join("\n") : file.content,
      filePath: anchor.filename,
      line: anchor.line,
      side: anchor.side,
      // The selection is the closest context there is; without one, fall
      // back to slicing the file diff around the anchor.
      contextHunk: contextLines.length > 0 ? contextLines.join("\n") : undefined,
      fullDiff: file.content,
      changeStatus: file.status,
      thread,
      username,
    })

    if (rawContent !== null) {
      const result = parseEditorOutput(rawContent)

      // Handle edited comments
      for (const [shortId, newBody] of result.editedComments) {
        // Find the full comment by short ID
        const comment = state.comments.find((c) => c.id.startsWith(shortId) || c.id === shortId)
        if (!comment) continue

        // Get the current display body (localEdit or body)
        const currentBody = comment.localEdit ?? comment.body
        // Compare trimmed versions to avoid whitespace-only changes
        if (newBody.trim() === currentBody.trim()) continue

        let updatedComment: Comment

        if (comment.status === "synced") {
          // For synced comments, store edit in localEdit (user presses S to push)
          // If edit matches original body, clear localEdit
          if (newBody === comment.body) {
            updatedComment = { ...comment, localEdit: undefined }
          } else {
            updatedComment = { ...comment, localEdit: newBody }
          }
        } else {
          // For local/pending comments, edit body directly
          updatedComment = { ...comment, body: newBody }
        }

        if (stillOpen()) {
          ctx.setState((s) => ({
            ...s,
            comments: s.comments.map((c) => (c.id === comment.id ? updatedComment : c)),
          }))
        }
        await persist(updatedComment)
      }

      // Handle new reply
      if (result.newReply) {
        const comment = createComment(
          anchor.filename,
          anchor.line,
          result.newReply,
          anchor.side,
          username
        )
        // Use the selection context if available, otherwise extract from file
        const hunk =
          contextLines.length > 0 ? contextLines.join("\n") : diffHunkAt(file.content, anchor.line, anchor.side)
        if (hunk) comment.diffHunk = hunk

        // Written where GitHub has no anchor: a note, refused by every
        // publish path rather than lost to a 422 (spec 085).
        if (anchor.note) {
          comment.kind = "note"
          comment.anchorHash = lineMapping.hashAt(scope.lines[scope.lines.length - 1]!)
        }

        // Only a reply joins a thread, by its root. `C` from the diff starts
        // one of its own, the way `c` does (spec 081).
        if (thread.length > 0 && options.replyTo) comment.inReplyTo = options.replyTo

        if (stillOpen()) ctx.setState((s) => addComment(s, comment))
        await persist(comment)
      }

      if (saved > 0 && !stillOpen()) ctx.toast.show("Comment saved to the review it was written in", "info")
    }
  } finally {
    // Exit visual mode if we were in it
    const currentVimState = ctx.getVimState()
    if (isVisualMode(currentVimState)) {
      ctx.setVimState(exitVisualMode(currentVimState))
    }

    // Resume TUI
    ctx.resumeRenderer()
    ctx.render()
  }
}

/**
 * Get the comment under cursor in the diff view.
 */
export function getCurrentComment(ctx: CommentsContext): Comment | null {
  const state = ctx.getState()
  const vimState = ctx.getVimState()
  const lineMapping = ctx.getLineMapping()

  const anchor = lineMapping.getCommentAnchor(vimState.line, ctx.getCommentScope().pane)
  if (!anchor) return null

  // Find submittable comments on this line:
  // - local comments (not yet on GitHub)
  // - synced comments with localEdit (pending update)
  const submittableComments = state.comments.filter(
    (c) =>
      c.filename === anchor.filename &&
      c.line === anchor.line &&
      c.side === anchor.side &&
      (c.status === "local" || c.localEdit !== undefined)
  )

  return submittableComments[submittableComments.length - 1] ?? null
}

/**
 * Submit a single comment immediately to GitHub
 */
export async function handleSubmitSingleComment(
  ctx: CommentsContext,
  comment?: Comment
): Promise<void> {
  const state = ctx.getState()
  // Read once: the comment is sent to, and saved under, the review it was submitted from.
  const { prInfo, source } = state

  // Check we're in PR mode
  if (state.appMode !== "pr" || !prInfo) {
    return
  }

  // Get the comment to submit
  const toSubmit = comment ?? getCurrentComment(ctx)
  if (!toSubmit) {
    return
  }

  if (isLocallyResolved(toSubmit, state.comments)) {
    ctx.toast.show("Thread is resolved locally — reopen it with x to post", "info")
    ctx.render()
    return
  }

  if (isAgentComment(toSubmit, state.comments)) {
    ctx.toast.show("Agent threads stay local — they are never posted", "info")
    ctx.render()
    return
  }

  // Check if this is an edit to a synced comment
  const isEdit = toSubmit.status === "synced" && toSubmit.localEdit !== undefined

  // Must be either local or an edited synced comment
  if (toSubmit.status !== "local" && !isEdit) {
    return
  }

  const { owner, repo, number: prNumber } = prInfo
  let result: SubmitResult

  if (isEdit && toSubmit.githubId) {
    // Update existing comment on GitHub
    result = await updateComment(owner, repo, toSubmit.githubId, toSubmit.localEdit!)
  } else {
    // New comment - need head SHA
    let headSha: string
    try {
      headSha = await getPrHeadSha(prNumber, owner, repo)
    } catch (err) {
      ctx.toast.show("Failed to get PR info", "error")
      ctx.render()
      setTimeout(() => {
        ctx.toast.clear()
        ctx.render()
      }, 5000)
      return
    }

    // Check if this is a reply
    if (toSubmit.inReplyTo) {
      // Find parent comment's GitHub ID
      const parentComment = state.comments.find((c) => c.id === toSubmit.inReplyTo)
      if (!parentComment?.githubId) {
        // Can't reply to unsynced comment
        return
      }
      result = await submitReply(owner, repo, prNumber, toSubmit, parentComment.githubId)
    } else {
      result = await submitSingleComment(owner, repo, prNumber, toSubmit, headSha, commentRange(toSubmit))
    }
  }

  if (result.success) {
    // Ensure we have the author set (might be missing for older comments)
    let author = toSubmit.author
    if (!author) {
      try {
        author = await getCurrentUser()
      } catch {
        // Leave undefined if we can't get the user
      }
    }

    let updatedComment: Comment
    let toastMessage: string

    if (isEdit) {
      // For edits: update body with localEdit content, clear localEdit
      updatedComment = {
        ...toSubmit,
        body: toSubmit.localEdit!,
        localEdit: undefined,
        author,
      }
      toastMessage = "Comment updated"
    } else {
      // For new comments: set synced status and GitHub IDs
      updatedComment = {
        ...toSubmit,
        status: "synced",
        githubId: result.githubId,
        githubUrl: result.githubUrl,
        author,
      }
      toastMessage = "Comment submitted"
    }

    // Update state and show success toast
    ctx.setState((s) => ({
      ...s,
      comments: s.comments.map((c) => (c.id === toSubmit.id ? updatedComment : c)),
    }))
    ctx.toast.show(toastMessage, "success")

    // Persist to storage
    await saveComment(updatedComment, source)

    ctx.render()

    // Auto-clear toast after 3 seconds
    setTimeout(() => {
      ctx.toast.clear()
      ctx.render()
    }, 3000)
  } else {
    // Check for pending review error and provide actionable message
    let errorMessage = result.error ?? "Failed to submit comment"
    if (errorMessage.includes("pending review") || errorMessage.includes("user_id can only have one")) {
      errorMessage = "You have a pending review. Use gS to submit as review instead."
    }
    ctx.toast.show(errorMessage, "error")
    ctx.render()

    // Auto-clear error toast after 5 seconds
    setTimeout(() => {
      ctx.toast.clear()
      ctx.render()
    }, 5000)
  }
}

/**
 * Delete a comment.
 * Local comments are deleted immediately.
 * Synced comments show a confirmation dialog before deleting on GitHub.
 */
export async function handleDeleteComment(
  ctx: CommentsContext,
  comment?: Comment
): Promise<void> {
  // Get the comment to delete
  const toDelete = comment ?? getCurrentComment(ctx)
  if (!toDelete) {
    return
  }

  // Check if comment is synced (exists on GitHub)
  if (toDelete.status === "synced") {
    const state = ctx.getState()
    // Must be in PR mode with valid prInfo and have a GitHub ID
    if (state.appMode !== "pr" || !state.prInfo || !toDelete.githubId) {
      ctx.toast.show("Cannot delete: missing GitHub info", "error")
      ctx.render()
      setTimeout(() => {
        ctx.toast.clear()
        ctx.render()
      }, 3000)
      return
    }

    // Show confirmation dialog
    const truncatedBody = toDelete.body.length > 50
      ? toDelete.body.slice(0, 47) + "..."
      : toDelete.body
    
    ctx.confirm.show({
      title: "Delete Comment",
      message: "Delete this comment on GitHub?",
      details: truncatedBody,
      onConfirm: () => executeDeleteOnGitHub(ctx, toDelete),
      onCancel: () => {
        ctx.confirm.close()
        ctx.render()
      },
    })
    ctx.render()
    return
  }

  // Local comments: delete immediately
  await performDelete(ctx, toDelete)
}

/**
 * Execute the GitHub delete after confirmation
 */
async function executeDeleteOnGitHub(ctx: CommentsContext, toDelete: Comment): Promise<void> {
  const { prInfo } = ctx.getState()
  if (!prInfo || !toDelete.githubId) {
    ctx.confirm.close()
    ctx.toast.show("Cannot delete: missing GitHub info", "error")
    ctx.render()
    return
  }

  const { owner, repo } = prInfo

  // Close dialog and show loading toast
  ctx.confirm.close()
  ctx.toast.show("Deleting comment...", "info")
  ctx.render()

  // Delete on GitHub
  const result = await deleteGitHubComment(owner, repo, toDelete.githubId)

  if (!result.success) {
    ctx.toast.show(result.error ?? "Failed to delete comment", "error")
    ctx.render()
    setTimeout(() => {
      ctx.toast.clear()
      ctx.render()
    }, 5000)
    return
  }

  // Delete locally
  await performDelete(ctx, toDelete)
}

/**
 * Perform the actual delete (from state and storage)
 */
async function performDelete(ctx: CommentsContext, toDelete: Comment): Promise<void> {
  const { source } = ctx.getState()
  // Delete the comment from state
  ctx.setState((s) => deleteComment(s, toDelete.id))

  // Delete from storage
  await deleteCommentFile(toDelete.id, source)

  // Show success toast
  ctx.toast.show("Comment deleted", "success")
  ctx.render()

  // Auto-clear toast after 3 seconds
  setTimeout(() => {
    ctx.toast.clear()
    ctx.render()
  }, 3000)
}


/**
 * Delete every local comment for this review, resolved or not (spec 049).
 * Synced comments stay — they're GitHub's. Confirmed first: the files are
 * the only copy.
 */
export async function handleClearLocalComments(ctx: CommentsContext): Promise<void> {
  const state = ctx.getState()
  const count = state.comments.filter((c) => c.status === "local").length
  if (count === 0) {
    ctx.toast.show("No local comments to clear", "info")
    ctx.render()
    return
  }

  ctx.confirm.show({
    title: "Clear Local Comments",
    message: `Delete ${count} local comment${count === 1 ? "" : "s"}? They were never sent to GitHub.`,
    onConfirm: () => {
      void (async () => {
        const removed = await clearLocalComments(ctx.getState().source)
        ctx.confirm.close()
        ctx.setState((s2) => ({
          ...s2,
          comments: s2.comments.filter((c) => c.status !== "local"),
        }))
        ctx.toast.show(`Removed ${removed} local comment${removed === 1 ? "" : "s"}`, "success")
        ctx.render()
      })()
    },
    onCancel: () => {
      ctx.confirm.close()
      ctx.render()
    },
  })
  ctx.render()
}
