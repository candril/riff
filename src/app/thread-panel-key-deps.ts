import type { AppKeyContext } from "./key-context"
import type { LinksPicker } from "./links-picker"
import type { Comment } from "../types"
import { threadPanelGeometry } from "./thread-panel-geometry"
import type { ThreadPanelKeyDeps } from "../features/inline-comment-overlay/view-keys"
import {
  getInlineCommentOverlayComments,
  getInlineCommentOverlayDisplayOrder,
  openInlineCommentOverlay,
} from "../state"
import { openCommentImages } from "../features/inline-comment-overlay/handlers"
import { copyToClipboard } from "../utils/clipboard"
import * as commentsFeature from "../features/comments"
import * as externalTools from "../features/external-tools"
import * as fileNavigation from "../features/file-navigation"
import * as prOperations from "../features/pr-operations"
import * as threadMotion from "../features/thread-motion"
import { deleteConversationComment } from "../features/inline-comment-overlay/conversation-send"
import { conversationSendDeps } from "./composer-key-deps"

/** What the thread panel's view-mode keys need of the app. */
export function threadPanelKeyDeps(ctx: AppKeyContext, links: LinksPicker): ThreadPanelKeyDeps {
  return {
    getState: ctx.getState,
    setState: ctx.setState,
    render: ctx.render,
    toast: ctx.toast,
    searchActive: () => ctx.getSearchState().active,
    filePicker: ctx.filePicker,
    commentsPicker: ctx.commentsPicker,
    occurrencePicker: ctx.occurrencePicker,
    marksPicker: ctx.marksPicker,
    commitPicker: ctx.commitPicker,
    actionMenu: ctx.actionMenu,
    activityFeed: ctx.activityFeed,
    prInfoFilter: ctx.prInfoFilter,
    prCommentInput: ctx.prCommentInput,
    chat: ctx.chat,
    commentDrafts: ctx.commentDrafts,
    composerPickers: ctx.composerPickers,
    codePeek: ctx.codePeek,
    handleReplyExternal: (replyTo) =>
      commentsFeature.handleAddComment(ctx.commentsContext, { replyTo }),
    handleEditExternal: (replyTo) =>
      commentsFeature.handleAddComment(ctx.commentsContext, { replyTo }),
    handleDelete: (comment) =>
      commentsFeature.handleDeleteComment(ctx.commentsContext, comment),
    handleSubmit: (comment) =>
      commentsFeature.handleSubmitSingleComment(ctx.commentsContext, comment),
    handleToggleResolved: (thread) =>
      prOperations.handleToggleThreadResolved(ctx.prOperationsContext, thread),
    handleToggleOpenOnly: () => ctx.toggleOpenThreadsOnly(),
    handleJumpAdjacent: (direction) =>
      threadMotion.jumpOverlayToAdjacentThread(direction, ctx.threadMotionContext),
    onToggleHelp: () => {
      ctx.help.toggle()
      ctx.render()
    },
    onReact: () => links.openReactPicker(),
    onOpenLinks: (comment, action) => {
      // The panel's comments, the highlighted one first: the same list
      // the overview offers, scoped to what this panel is showing.
      const rest = getInlineCommentOverlayComments(ctx.getState()).filter(
        (other) => other.id !== comment.id
      )
      links.openLinksPicker(
        [comment, ...rest].map((c) => ({
          title: `@${c.author || "you"}`,
          text: c.localEdit ?? c.body,
        })),
        links.linksTitle(action),
        action
      )
    },
    handleStartNewComment: () => {
      // Silently no-op when the cursor isn't on a commentable line —
      // the panel hint footer already advertises `n`, so the user
      // can move the cursor and try again.
      const lineMapping = ctx.getLineMapping()
      const vimState = ctx.getVimState()
      const anchor = lineMapping.getCommentAnchor(vimState.line, ctx.getCommentScope().pane)
      if (!anchor) {
        ctx.toast.show("Move cursor to a commentable line first", "info")
        ctx.render()
        setTimeout(() => {
          ctx.toast.clear()
          ctx.render()
        }, 2500)
        return
      }
      ctx.setState((s) =>
        openInlineCommentOverlay(
          s,
          anchor.filename,
          anchor.line,
          anchor.side,
          "compose",
          undefined,
          undefined,
          { draft: ctx.commentDrafts.on(anchor) }
        )
      )
      ctx.composerPickers.clear()
      ctx.codePeek.close()
      ctx.render()
    },
    handleCopyLink: (comment) => {
      void ctx.handleCopyCommentLink(comment)
    },
    handleCopyBody: (comment) => {
      // The toast waits for the clipboard helper: "copied" over an empty clipboard is worse than a late toast.
      void copyToClipboard(comment.localEdit ?? comment.body).then((copied) => {
        if (copied.ok) ctx.toast.show("Comment copied", "success")
        else ctx.toast.show(`Copy failed: ${copied.error}`, "error")
        ctx.render()
        setTimeout(() => {
          ctx.toast.clear()
          ctx.render()
        }, 2000)
      })
    },
    handleOpenInEditor: (comment) => {
      void externalTools.handleOpenFileAtLine(
        ctx.externalToolsContext,
        comment.filename,
        comment.line
      )
    },
    handleOpenImages: (comment) => {
      openCommentImages(ctx, comment)
    },
    getPanelLayout: () => ctx.threadPanelLayout(),
    getPanelTextWidth: () => threadPanelGeometry(ctx.getState(), { open: ctx.chat.column.open(), expanded: ctx.chat.column.expanded() }, ctx.renderer, ctx.composer.value).budget.textWidth,
    openConversationEntry: (comment) => {
      const ref = comment.conversation
      if (!ref) return
      if (ref.kind === "comment") ctx.followLinkTarget?.({ kind: "issue-comment", githubId: ref.githubId })
      else if (ref.reviewId !== undefined) ctx.followLinkTarget?.({ kind: "review", reviewId: ref.reviewId })
    },
    handleConversationReplyExternal: () => ctx.executeAction("add-pr-comment"),
    handleDeleteConversationComment: (comment) => {
      const body = comment.body.length > 50 ? `${comment.body.slice(0, 47)}...` : comment.body
      ctx.confirm.show({
        title: "Delete Comment",
        message: "Delete this PR comment on GitHub?",
        details: body,
        onConfirm: () => {
          ctx.confirm.close()
          void deleteConversationComment(conversationSendDeps(ctx), comment)
        },
        onCancel: () => {
          ctx.confirm.close()
          ctx.render()
        },
      })
      ctx.render()
    },
    currentUser: () => ctx.commentsContext.getCachedCurrentUser(),
    syncCursorToHighlight: () => {
      // Cross-file moves switch files first in single-file view.
      const s = ctx.getState()
      const ov = s.inlineCommentOverlay
      if (!ov.open) return
      const derived = getInlineCommentOverlayDisplayOrder(s)
      const highlighted = derived[ov.highlightedIndex]
      // The PR's conversation is on no line, and a shelf's row stands for many: the diff stays where it is (spec 119).
      if (!highlighted || highlighted.conversation || highlighted.shelf) return
      syncDiffCursorTo(ctx, highlighted)
    },
  }
}

/**
 * The diff cursor on the line a thread panel's highlighted comment is
 * written on, as j/k move it: both panels keep the diff beside what they
 * highlight.
 */
export function syncDiffCursorTo(
  ctx: Pick<AppKeyContext, "getState" | "setState" | "getLineMapping" | "getVimState" | "setVimState" | "ensureCursorVisible" | "fileNavContext">,
  highlighted: Comment
): void {
  const s = ctx.getState()
  // Opened over the overview or the feed, the panel is talking about
  // code that is not on screen. Moving to a comment is the moment
  // the reader asked to see it, so the diff comes back then — not on
  // `Ctrl-t`, which is just "show me what was said". `Ctrl-o` goes
  // back to where the overview was.
  if (s.viewMode !== "diff") {
    ctx.setState((st) => ({ ...st, viewMode: "diff", previousView: st.viewMode }))
  }

  const inSingleFileView = s.selectedFileIndex !== null
  const targetFileIndex = s.files.findIndex((f) => f.filename === highlighted.filename)
  if (
    inSingleFileView &&
    targetFileIndex !== -1 &&
    targetFileIndex !== s.selectedFileIndex
  ) {
    fileNavigation.handleSelectFile(targetFileIndex, ctx.fileNavContext)
  } else {
    fileNavigation.ensureFileExpanded(highlighted.filename, ctx.fileNavContext)
  }

  const mapping = ctx.getLineMapping()
  const visualLine = mapping.findLineForComment(highlighted)
  if (visualLine !== null) {
    ctx.setVimState({ ...ctx.getVimState(), line: visualLine })
    ctx.ensureCursorVisible()
  }
}
