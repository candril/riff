/**
 * What the thread panel sends to the PR's conversation (spec 119): a reply,
 * an edit or a delete goes straight to GitHub, since riff keeps no
 * conversation comment of its own to save first.
 */

import type { AppState } from "../../state"
import { cancelInlineComposer, getInlineCommentOverlayDisplayOrder } from "../../state"
import type { PrConversationComment, PrInfo } from "../../providers/github/types"
import type { Comment } from "../../types"
import { deleteIssueComment, submitPrComment, updateIssueComment } from "../../providers/github/mutations"
import type { ToastState } from "../toast/state"
import { draftOn, type CommentDraftsState } from "./drafts-state"
import type { ComposerPickersState } from "./composer-pickers-state"
import { conversationEntries } from "./conversation"

export interface ConversationGitHub {
  post: typeof submitPrComment
  update: typeof updateIssueComment
  remove: typeof deleteIssueComment
}

export const liveConversationGitHub: ConversationGitHub = {
  post: submitPrComment,
  update: updateIssueComment,
  remove: deleteIssueComment,
}

export interface ConversationSendDeps {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  render: () => void
  toast: Pick<ToastState, "show" | "clear">
  commentDrafts: Pick<CommentDraftsState, "forget">
  composerPickers: Pick<ComposerPickersState, "clear">
  /** The conversation lives in the PR info, which GitHub is asked for again. */
  settlePrInfo: (prInfo: PrInfo) => void
  github: ConversationGitHub
}

/** One send at a time: a second Enter while GitHub answers would post the comment twice. */
let sending = false

/**
 * Sends what the composer holds: a new PR comment for a reply, the new body
 * for an edit. The composer stays open with its text until GitHub has it,
 * so a failure loses nothing. Resolves to whether it was sent.
 */
export async function sendConversationDraft(deps: ConversationSendDeps): Promise<boolean> {
  const state = deps.getState()
  const ov = state.inlineCommentOverlay
  const prInfo = state.prInfo
  if (!ov.open || !ov.conversation || !prInfo || sending) return false
  const body = ov.input.trim()
  if (!body) return false

  const edited = ov.mode === "edit" ? editedComment(prInfo, ov.editingId) : null
  if (ov.mode === "edit") {
    if (!edited || body === edited.body.trim()) {
      close(deps)
      return false
    }
  }

  sending = true
  show(deps, edited ? "Saving edit…" : "Posting comment…", "info")
  try {
    const result = edited
      ? await deps.github.update(prInfo.owner, prInfo.repo, edited.id, body)
      : await deps.github.post(prInfo.owner, prInfo.repo, prInfo.number, body)
    if (!result.success) {
      flash(deps, `Error: ${result.error ?? "GitHub refused it"}`, "error")
      return false
    }
    deps.commentDrafts.forget(draftOn(ov))
    close(deps)
    if (edited) deps.setState((s) => withConversation(s, (comments) => comments.map((c) => (c.id === edited.id ? { ...c, body } : c))))
    deps.settlePrInfo(prInfo)
    flash(deps, edited ? "Comment updated" : "Comment posted", "success")
    return true
  } finally {
    sending = false
  }
}

/** Deletes one of the reader's own conversation comments; the caller has had it confirmed. */
export async function deleteConversationComment(deps: ConversationSendDeps, entry: Comment): Promise<boolean> {
  const prInfo = deps.getState().prInfo
  if (!prInfo || entry.conversation?.kind !== "comment") return false
  const githubId = entry.conversation.githubId
  show(deps, "Deleting comment…", "info")
  const result = await deps.github.remove(prInfo.owner, prInfo.repo, githubId)
  if (!result.success) {
    flash(deps, `Error: ${result.error ?? "GitHub refused it"}`, "error")
    return false
  }
  deps.setState((s) => clampHighlight(withConversation(s, (comments) => comments.filter((c) => c.id !== githubId))))
  deps.settlePrInfo(prInfo)
  flash(deps, "Comment deleted", "success")
  return true
}

function editedComment(prInfo: PrInfo, editingId: string | null): PrConversationComment | null {
  const entry = conversationEntries(prInfo).find((c) => c.id === editingId)
  if (entry?.conversation?.kind !== "comment") return null
  const { githubId } = entry.conversation
  return prInfo.conversationComments?.find((c) => c.id === githubId) ?? null
}

function withConversation(state: AppState, change: (comments: PrConversationComment[]) => PrConversationComment[]): AppState {
  if (!state.prInfo) return state
  return { ...state, prInfo: { ...state.prInfo, conversationComments: change(state.prInfo.conversationComments ?? []) } }
}

/** The entry deleted may have been the panel's last. */
function clampHighlight(state: AppState): AppState {
  const ov = state.inlineCommentOverlay
  const last = Math.max(0, getInlineCommentOverlayDisplayOrder(state).length - 1)
  if (ov.highlightedIndex <= last) return state
  return { ...state, inlineCommentOverlay: { ...ov, highlightedIndex: last } }
}

function close(deps: ConversationSendDeps): void {
  deps.setState(cancelInlineComposer)
  deps.composerPickers.clear()
  deps.render()
}

function show(deps: ConversationSendDeps, message: string, kind: "info" | "error" | "success"): void {
  deps.toast.show(message, kind)
  deps.render()
}

function flash(deps: ConversationSendDeps, message: string, kind: "info" | "error" | "success"): void {
  show(deps, message, kind)
  setTimeout(() => {
    deps.toast.clear()
    deps.render()
  }, kind === "error" ? 4000 : 2000)
}
