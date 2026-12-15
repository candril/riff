import type { AppState } from "../../state"
import type { SyncFocus, SyncPreviewState } from "./state"
import type { ToastState } from "../toast/state"
import { gatherSyncItems } from "../../components/sync-items"

export interface SyncPreviewOpenContext {
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  render: () => void
  toast: Pick<ToastState, "show" | "clear">
  syncPreview: Pick<SyncPreviewState, "show">
  /** How many pending code edits the review holds (spec 122); none when absent. */
  pendingEdits?: () => number
}

/**
 * Opens the sync preview (gs); a local review has no PR to sync to. It
 * opens on the comments unless asked for the edits (the palette's Apply
 * edits), or there are edits and no comments to sync.
 */
export function handleOpenSyncPreview(ctx: SyncPreviewOpenContext, on?: SyncFocus): void {
  const state = ctx.getState()
  if (state.appMode !== "pr") {
    ctx.toast.show("Sync only available in PR mode", "error")
    ctx.render()
    setTimeout(() => {
      ctx.toast.clear()
      ctx.render()
    }, 3000)
    return
  }

  const edits = ctx.pendingEdits?.() ?? 0
  const focus = on ?? (edits > 0 && gatherSyncItems(state.comments).length === 0 ? "edits" : "comments")
  ctx.syncPreview.show(focus)
  ctx.render()
}

/** Whether the preview has both comments to sync and edits to apply, so Tab has somewhere to go. */
export function syncHasBothSections(state: AppState, pendingEdits: number): boolean {
  return pendingEdits > 0 && gatherSyncItems(state.comments).length > 0
}
