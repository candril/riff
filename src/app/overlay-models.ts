import { reviewCandidates } from "../utils/publishable"
import { version } from "../version"
import { getInlineCommentOverlayComments } from "../state"
import * as commentsFeature from "../features/comments"
import { toastModel } from "../components/notification-model"
import { gatherSyncItems } from "../components/sync-items"
import { syncPreviewModel } from "../components/sync-preview-model"
import { reviewPreviewModel } from "../components/review-preview-model"
import { helpOverlayModel } from "../components/help-overlay-model"
import { blamePeekModel } from "../components/blame-peek-model"
import { diffPeekModel, hunkPeekModel } from "./peeks"
import type { Frame } from "./frame"

/** What each overlay draws for `frame`, or null while it is not shown. */
export function overlayModels({ state, vimState, mapping, cachedCurrentUser, width, height, now, help, confirmDialog, sessionPicker, syncPreview, edits, reviewPreview, pendingReview, toast, linePeek, blamePeek, codePeekId }: Frame) {
  const peeked = state.inlineCommentOverlay.open ? codePeekId : null
  return {
    toast: toast ? toastModel(toast.message, toast.type) : null,
    confirmDialog,
    sessionPicker: sessionPicker ?? null,
    reviewPreview: reviewPreview
      ? reviewPreviewModel(
          commentsFeature.validateCommentsForSubmit(reviewCandidates(state.comments), state.files),
          reviewPreview,
          pendingReview,
          state.prInfo !== null && cachedCurrentUser === state.prInfo.author
        )
      : null,
    syncPreview: syncPreview ? syncPreviewModel(gatherSyncItems(state.comments), { ...syncPreview, edits: edits?.edits ?? [], lost: lostEditIds(edits) }) : null,
    helpOverlay: help.open ? helpOverlayModel(version, help.scroll, height, width) : null,
    diffPeek:
      linePeek && state.viewMode === "diff"
        ? diffPeekModel(mapping, vimState.line, linePeek.side, linePeek.scroll, width, height)
        : null,
    blamePeek:
      blamePeek && state.viewMode === "diff"
        ? blamePeekModel({ ...blamePeek, now, terminalWidth: width, terminalHeight: height })
        : null,
    hunkPeek:
      peeked !== null ? hunkPeekModel(getInlineCommentOverlayComments(state), peeked, width, height) : null,
  }
}

export type OverlayModels = ReturnType<typeof overlayModels>

/** The edits drift lost, which the sync preview lists as not applying (spec 122). */
function lostEditIds(edits: Frame["edits"]): ReadonlySet<string> {
  const placement = edits?.placement ?? {}
  return new Set(Object.keys(placement).filter((id) => placement[id]!.kind === "lost"))
}
