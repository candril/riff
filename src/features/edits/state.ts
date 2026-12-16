/**
 * The review's edits made from riff (spec 122): pending edits on a PR, hand
 * edits in local mode, and which of them did not apply. They live in the
 * review key's store, not in AppState (ADR-003); `load` reads them afresh.
 * Actions update the list in memory only: callers write the store first
 * and then `upsert` / `drop` what they wrote, and `render()` after.
 */

import { createSignal } from "solid-js"
import type { FileContentCache } from "../file-content/state"
import { cachedNewLines, editPlacement, placeEdits, type EditPlacement } from "./drift"
import { drawnEdits, type DrawnEdit } from "./drawn"
import type { Edit } from "./types"

export type EditsLoader = () => readonly Edit[] | Promise<readonly Edit[]>

export const noEdits: EditsLoader = () => []

export interface EditCounts {
  /** Pending edits drawn on the loaded head. */
  pending: number
  /** Pending edits made against another head whose lines are still found: drawn where they are, still applied. */
  stale: number
  /** Pending edits marked as not applying, or whose replaced lines are gone from the loaded head (lost). */
  failed: number
  /** Hand edits opencode has not been handed. */
  hand: number
  /**
   * Edits, pending or hand, handed to opencode to verify and not yet back
   * (spec 122, Verified by opencode): never stale or ✗, since the push they
   * wait for moves the head under them.
   */
  withOpencode: number
  /** Hand edits opencode built and tested green. */
  verified: number
}


/** What the frame carries of the edits, for the header, the diff signs and the sync preview. */
export interface EditsSnapshot {
  edits: readonly Edit[]
  /** The edits the diff draws, where drift found them (drawn.ts): no lost ones, no stale ones it did not find. */
  drawn: readonly DrawnEdit[]
  counts: EditCounts
  /** Where each edit is in the files as riff has them (drift.ts), by id. */
  placement: Readonly<Record<string, EditPlacement>>
}

export type EditsState = ReturnType<typeof createEditsState>

const byPlace = (a: Edit, b: Edit) =>
  a.path.localeCompare(b.path) || a.startLine - b.startLine || a.created.localeCompare(b.created) || a.id.localeCompare(b.id)

/**
 * `head` is the loaded head sha on a PR (null in local mode or before it is
 * known): a pending edit made against any other is stale. `contents` is
 * riff's cache of the files: an edit is placed on the new side of it (the
 * head, or the working copy), moved where its lines went, lost where they
 * are gone (drift.ts). Without it every edit is unchecked at its stored lines.
 */
export function createEditsState(
  loader: EditsLoader = noEdits,
  head: () => string | null = () => null,
  contents?: () => FileContentCache
) {
  const [edits, setEdits] = createSignal<readonly Edit[]>([])

  // Read many times a frame; placed again only when the edits or the files change.
  let placedFor: { edits: readonly Edit[]; contents: FileContentCache | undefined; placement: Readonly<Record<string, EditPlacement>> } | null = null
  const placements = (): Readonly<Record<string, EditPlacement>> => {
    const list = edits()
    const files = contents?.()
    if (placedFor && placedFor.edits === list && placedFor.contents === files) return placedFor.placement
    const placement = placeEdits(list, files ? cachedNewLines(files) : () => undefined)
    placedFor = { edits: list, contents: files, placement }
    return placement
  }
  const placement = (edit: Edit): EditPlacement => placements()[edit.id] ?? editPlacement(edit, undefined)
  const isLost = (edit: Edit): boolean => placement(edit).kind === "lost"

  const isStale = (edit: Edit): boolean => {
    const at = head()
    return edit.kind === "pending" && at !== null && edit.base !== at
  }
  const isFailed = (edit: Edit): boolean => edit.state.kind === "failed"

  const counts = (): EditCounts => {
    const result: EditCounts = { pending: 0, stale: 0, failed: 0, hand: 0, withOpencode: 0, verified: 0 }
    for (const edit of edits()) {
      if (edit.opencode?.verified) result.verified++
      else if (edit.opencode) result.withOpencode++
      else if (edit.kind === "hand") result.hand++
      else if (isFailed(edit) || isLost(edit)) result.failed++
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
    /** Its lines are gone from the file as riff has it: drawn nowhere, and a pending one cannot apply. */
    isLost,
    placement,
    placements,
    stale: (): readonly Edit[] => edits().filter(isStale),
    drawn: (): readonly DrawnEdit[] => drawnEdits(edits(), placement, isStale),
    failed: (): readonly Edit[] => edits().filter(isFailed),
    lost: (): readonly Edit[] => edits().filter(isLost),
    snapshot: (): EditsSnapshot => ({
      edits: edits(),
      drawn: drawnEdits(edits(), placement, isStale),
      counts: counts(),
      placement: placements(),
    }),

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

/** What Apply edits would take: every pending edit, stale or marked `✗` included; hand edits and those with opencode never. */
export function pendingEditCount(counts: EditCounts): number {
  return counts.pending + counts.stale + counts.failed
}

/** The pending edits riff alone has: what Apply and a hand-off to opencode take. */
export function ownPendingEdits(edits: readonly Edit[]): Edit[] {
  return edits.filter((edit) => edit.kind === "pending" && !edit.opencode)
}

/** A hand edit not yet handed to opencode, or one it failed on and handed back. */
export function unverifiedHandEdits(edits: readonly Edit[]): Edit[] {
  return edits.filter((edit) => edit.kind === "hand" && !edit.opencode)
}
