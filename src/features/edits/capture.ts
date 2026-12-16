import { randomUUID } from "crypto"
import { readFile } from "fs/promises"
import { hashLines } from "../../utils/line-hash"
import { diffLines, splitLines } from "../../utils/line-diff"
import type { Edit, EditHunk, EditKind } from "./types"

/** Runs `$EDITOR` on the file and resolves once it is closed (nvim exited, or the tmux window closed). */
export type EditOpener = () => Promise<void>

/** The editor never started (no such program, no tmux window): the reader saw nothing to edit. */
export class EditorNotOpened extends Error {}

export interface CaptureOptions {
  /**
   * The text to diff against in place of the file as it reads before the
   * opener runs. On a PR the opened file already holds the pending edits, but
   * the baseline is the head without them, so reverting one drops it.
   */
  baseline?: string
}

/** The file's text, or "" when it is not there: a file nvim creates is all insertion. */
const readText = (path: string): Promise<string> => readFile(path, "utf8").catch(() => "")

/**
 * What the reader changed in `absolutePath` from riff: the file is read
 * (the baseline), `open` runs, the file is read again, and the two are
 * diffed into zero-context hunks. Nothing changed is no hunks. An opener
 * that throws throws here, and nothing is captured.
 */
export async function captureEdit(absolutePath: string, open: EditOpener, options: CaptureOptions = {}): Promise<EditHunk[]> {
  const baseline = options.baseline ?? (await readText(absolutePath))
  await open()
  const after = await readText(absolutePath)
  return diffLines(splitLines(baseline), splitLines(after))
}

export interface EditsFromCapture {
  kind: EditKind
  /** Repo-relative path, as stored. */
  path: string
  /** Head sha (pending) or `@`'s change id (hand). */
  base: string
  capture?: string
  now?: Date
}

/** One capture's hunks as edits to store: fresh ids, one capture id, `before` hashed. */
export function editsFromHunks(hunks: readonly EditHunk[], from: EditsFromCapture): Edit[] {
  const capture = from.capture ?? randomUUID()
  const created = (from.now ?? new Date()).toISOString()
  return hunks.map((hunk) => ({
    ...hunk,
    id: randomUUID(),
    kind: from.kind,
    path: from.path,
    base: from.base,
    beforeHash: hashLines(hunk.before),
    capture,
    created,
    state: { kind: "pending" },
  }))
}
