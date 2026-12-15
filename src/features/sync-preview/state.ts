/**
 * The sync preview's state. The feature owns it rather than AppState, which
 * sheds one slice per feature this way (spec 100, M6; ADR-003).
 *
 * The preview sends two things: comments (Sync) and pending code edits
 * (Apply, spec 122). `focus` says which one Enter sends; an apply runs on
 * after the preview closes, so its status outlives `close`.
 */

import { batch, createSignal } from "solid-js"

export type SyncFocus = "comments" | "edits"

export interface ApplyStatus {
  tone: "progress" | "error" | "done"
  text: string
}

/** What the frame reads off the preview while it is open. */
export interface SyncPreviewSnapshot {
  loading: boolean
  focus: SyncFocus
  applying: boolean
  status: ApplyStatus | null
}

export type SyncPreviewState = ReturnType<typeof createSyncPreviewState>

export function createSyncPreviewState() {
  const [open, setOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [focus, setFocus] = createSignal<SyncFocus>("comments")
  const [applying, setApplying] = createSignal(false)
  const [status, setStatus] = createSignal<ApplyStatus | null>(null)

  return {
    open,
    loading,
    focus,
    applying,
    status,
    snapshot(): SyncPreviewSnapshot {
      return { loading: loading(), focus: focus(), applying: applying(), status: status() }
    },
    show(on: SyncFocus = "comments") {
      batch(() => {
        setOpen(true)
        setLoading(false)
        setFocus(on)
        // A finished apply's word is stale on the next open; a running one's is not.
        if (!applying()) setStatus(null)
      })
    },
    close() {
      batch(() => {
        setOpen(false)
        setLoading(false)
      })
    },
    startSync() {
      setLoading(true)
    },
    setFocus(on: SyncFocus) {
      setFocus(on)
    },
    startApply() {
      setApplying(true)
    },
    setStatus(next: ApplyStatus | null) {
      setStatus(next)
    },
    finishApply() {
      setApplying(false)
    },
  }
}
