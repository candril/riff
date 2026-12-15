/**
 * The review's edits made from riff (spec 122): pending edits on a PR, hand
 * edits in local mode, and which of them did not apply. They live in the
 * review key's store, not in AppState (ADR-003); `load` reads them afresh.
 * Actions update the list in memory only: callers write the store first
 * and then `upsert` / `drop` what they wrote, and `render()` after.
 */

import { createSignal } from "solid-js"
import type { Edit } from "./types"

export type EditsLoader = () => readonly Edit[] | Promise<readonly Edit[]>

export const noEdits: EditsLoader = () => []

export interface EditCounts {
  /** Pending edits drawn on the loaded head. */
  pending: number
  /** Pending edits made against another head: not drawn in P1, still applied. */
  stale: number
  /** Pending edits marked as not applying. */
  failed: number
  hand: number
}

/** What the frame carries of the edits, for the header, the diff signs and the sync preview. */
export interface EditsSnapshot {
  edits: readonly Edit[]
  /** The edits the diff draws: all but stale ones, which P1 does not place. */
  drawn: readonly Edit[]
  counts: EditCounts
}

export type EditsState = ReturnType<typeof createEditsState>

const byPlace = (a: Edit, b: Edit) =>
  a.path.localeCompare(b.path) || a.startLine - b.startLine || a.created.localeCompare(b.created) || a.id.localeCompare(b.id)

/**
 * `head` is the loaded head sha on a PR (null in local mode or before it is
 * known): a pending edit made against any other is stale.
 */
export function createEditsState(loader: EditsLoader = noEdits, head: () => string | null = () => null) {
  const [edits, setEdits] = createSignal<readonly Edit[]>([])

  const isStale = (edit: Edit): boolean => {
    const at = head()
    return edit.kind === "pending" && at !== null && edit.base !== at
  }
  const isFailed = (edit: Edit): boolean => edit.state.kind === "failed"

  const counts = (): EditCounts => {
    const result: EditCounts = { pending: 0, stale: 0, failed: 0, hand: 0 }
    for (const edit of edits()) {
      if (edit.kind === "hand") result.hand++
      else if (isFailed(edit)) result.failed++
      else if (isStale(edit)) result.stale++
      else result.pending++
    }
    return result
  }

  return {
    /** Every edit, by file then line. */
    list: edits,
    /** One file's edits, by line. */
    byFile: (path: string): readonly Edit[] => edits().filter((edit) => edit.path === path),
    counts,
    isStale,
    isFailed,
    stale: (): readonly Edit[] => edits().filter(isStale),
    drawn: (): readonly Edit[] => edits().filter((edit) => !isStale(edit)),
    failed: (): readonly Edit[] => edits().filter(isFailed),
    snapshot: (): EditsSnapshot => ({ edits: edits(), drawn: edits().filter((edit) => !isStale(edit)), counts: counts() }),

    async load(): Promise<void> {
      setEdits([...(await loader())].sort(byPlace))
    },
    /** Adds or replaces each edit by id. */
    upsert(next: readonly Edit[]): void {
      if (next.length === 0) return
      const ids = new Set(next.map((edit) => edit.id))
      setEdits([...edits().filter((edit) => !ids.has(edit.id)), ...next].sort(byPlace))
    },
    drop(ids: readonly string[]): void {
      if (ids.length === 0) return
      const gone = new Set(ids)
      setEdits(edits().filter((edit) => !gone.has(edit.id)))
    },
    reset(): void {
      setEdits([])
    },
  }
}

/** What Apply edits would take: every pending edit, stale or marked `✗` included; hand edits never. */
export function pendingEditCount(counts: EditCounts): number {
  return counts.pending + counts.stale + counts.failed
}
