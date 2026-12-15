import { mkdir, readdir, readFile, unlink } from "fs/promises"
import { join } from "path"
import type { Edit, EditKind } from "../features/edits/types"
import { writeAtomic } from "./agent-threads"
import { parseEdit, serializeEdit } from "./edits-md"
import { reviewStoreDir } from "./pr-store"

/*
 * Layout, per review key (beside agent-threads/):
 *   edits/<id>.md     one per hunk, rewritten whole, renamed into place
 *
 * One file per edit, so riff, `riff edits` and a hand edit never write the
 * same file for different edits, and a reader needs no lock: a write is a
 * rename, a drop an unlink.
 */

export const editsDir = (source: string, home?: string) => join(reviewStoreDir(source, home), "edits")

const editPath = (source: string, id: string, home?: string) => join(editsDir(source, home), `${id}.md`)

const byPlace = (a: Edit, b: Edit) =>
  a.path.localeCompare(b.path) || a.startLine - b.startLine || a.created.localeCompare(b.created) || a.id.localeCompare(b.id)

/** Every edit of the review, by file then line. A file that cannot be read as an edit is left out, never thrown. */
export async function loadEdits(source: string, home?: string): Promise<Edit[]> {
  let names: string[]
  try {
    names = await readdir(editsDir(source, home))
  } catch {
    return []
  }
  const edits = await Promise.all(
    names
      .filter((name) => name.endsWith(".md") && !name.startsWith("."))
      .map((name) => readFile(join(editsDir(source, home), name), "utf8").then(parseEdit, () => null))
  )
  return edits.filter((edit): edit is Edit => edit !== null).sort(byPlace)
}

/** Writes (or rewrites) one edit under its id. Safe to call from several processes at once. */
export async function writeEdit(source: string, edit: Edit, home?: string): Promise<void> {
  await mkdir(editsDir(source, home), { recursive: true })
  await writeAtomic(editPath(source, edit.id, home), serializeEdit(edit))
}

/** Removes one edit; an id already gone is not an error. */
export async function deleteEdit(source: string, id: string, home?: string): Promise<void> {
  await unlink(editPath(source, id, home)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
}

/**
 * The edits of `kind` on `path` become `next`: a capture's hunks replace every
 * edit of that file (spec 122, Capture). The new ones are written before the
 * old ones go, so a reader in between sees both rather than neither.
 * Returns the edits it removed.
 */
export async function replaceFileEdits(
  source: string,
  kind: EditKind,
  path: string,
  next: readonly Edit[],
  home?: string
): Promise<Edit[]> {
  const old = (await loadEdits(source, home)).filter((edit) => edit.kind === kind && edit.path === path)
  const kept = new Set(next.map((edit) => edit.id))
  for (const edit of next) await writeEdit(source, edit, home)
  const removed = old.filter((edit) => !kept.has(edit.id))
  await Promise.all(removed.map((edit) => deleteEdit(source, edit.id, home)))
  return removed
}

/** The edit files under `home` in place of the user's own, for a caller handed its store. */
export function editFiles(home?: string) {
  return {
    loadEdits: (source: string) => loadEdits(source, home),
    writeEdit: (source: string, edit: Edit) => writeEdit(source, edit, home),
    deleteEdit: (source: string, id: string) => deleteEdit(source, id, home),
    replaceFileEdits: (source: string, kind: EditKind, path: string, next: readonly Edit[]) => replaceFileEdits(source, kind, path, next, home),
  }
}

export type EditFiles = ReturnType<typeof editFiles>
