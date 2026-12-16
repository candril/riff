/**
 * Where nvim opens for `ge` / `gE` and what is kept of it (spec 122): on a
 * PR the file in riff's edit workspace, reset to the head with the file's
 * pending edits written in; in local mode the working copy's own file. Both
 * end in `captureEdit`, and the result replaces the file's edits of its kind
 * in the store, since the baseline is the file without them.
 */

import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { EditFiles } from "../../storage/edits"
import { splitLines } from "../../utils/line-diff"
import { captureEdit, editsFromHunks, EditorNotOpened, type EditOpener } from "./capture"
import { failureReason } from "../agent-threads/start-session"
import type { Edit, EditKind } from "./types"
import { prepareEditWorkspace, releaseEditWorkspace, type EditWorkspaceDeps, type EditWorkspacePr } from "./workspace"
import { editWorkspaceKey, editWorkspaceLock, type EditWorkspaceLock } from "./workspace-lock"

/** Builds the opener for a file: `$EDITOR` in place (`ge`) or in a tmux window until it closes (`gE`). */
export type EditorFor = (absolutePath: string, cwd: string) => EditOpener

export type CaptureOutcome =
  | {
      kind: "kept"
      path: string
      /** What the file's edits of this kind are now. */
      kept: Edit[]
      /** The file's earlier edits this capture replaced or dropped. */
      removed: Edit[]
      /** Something after the capture went wrong; the edits are kept all the same. */
      warning?: string
    }
  /** `opened` false: it stopped before the editor showed the file. */
  | { kind: "failed"; reason: string; opened: boolean }
  /** The PR has no clone to edit in; `ge` opens what it opens without edits. */
  | { kind: "no-clone" }

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, i) => line === b[i])

const byStart = (a: Edit, b: Edit) => a.startLine - b.startLine || a.created.localeCompare(b.created)

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

const failedWith = (error: unknown): CaptureOutcome => ({ kind: "failed", reason: reason(error), opened: !(error instanceof EditorNotOpened) })

/**
 * Edits written into the text they were made against: those whose replaced
 * lines read there as recorded go in, in order; one that does not, or that
 * overlaps one already written, is left `aside`, untouched.
 */
export function writeEditsInto(baseline: readonly string[], edits: readonly Edit[]): { lines: string[]; written: Edit[]; aside: Edit[] } {
  const lines: string[] = []
  const written: Edit[] = []
  const aside: Edit[] = []
  let read = 0
  for (const edit of [...edits].sort(byStart)) {
    const from = edit.startLine - 1
    const fits = from >= read && edit.endLine <= baseline.length && same(baseline.slice(from, edit.endLine), edit.before)
    if (!fits) {
      aside.push(edit)
      continue
    }
    lines.push(...baseline.slice(read, from), ...edit.after)
    read = edit.endLine
    written.push(edit)
  }
  lines.push(...baseline.slice(read))
  return { lines, written, aside }
}

/**
 * The text before the edits, from the file that holds them: each edit's
 * written lines sit at its start shifted by what the edits above it added
 * or took. One whose lines no longer read as recorded is `forgotten` and its
 * lines stay as they are; the shift still counts it, so its neighbours are
 * looked for where they would be.
 */
export function takeEditsOut(file: readonly string[], edits: readonly Edit[]): { lines: string[]; taken: Edit[]; forgotten: Edit[] } {
  const lines: string[] = []
  const taken: Edit[] = []
  const forgotten: Edit[] = []
  let read = 0
  let shift = 0
  for (const edit of [...edits].sort(byStart)) {
    const at = edit.startLine - 1 + shift
    shift += edit.after.length - edit.before.length
    if (at < read || !same(file.slice(at, at + edit.after.length), edit.after)) {
      forgotten.push(edit)
      continue
    }
    lines.push(...file.slice(read, at), ...edit.before)
    read = at + edit.after.length
    taken.push(edit)
  }
  lines.push(...file.slice(read))
  return { lines, taken, forgotten }
}

/** Lines back to text the way the file had it: a final newline when it had one. */
function joinLines(lines: readonly string[], finalNewline: boolean): string {
  if (lines.length === 0) return ""
  return lines.join("\n") + (finalNewline ? "\n" : "")
}

const readText = (path: string): Promise<string | null> => readFile(path, "utf8").catch(() => null)

interface StoreFor {
  source: string
  files: Pick<EditFiles, "loadEdits" | "replaceFileEdits">
}

async function keep(
  store: StoreFor,
  kind: EditKind,
  path: string,
  base: string,
  hunks: Parameters<typeof editsFromHunks>[0],
  aside: readonly Edit[]
): Promise<{ kept: Edit[]; removed: Edit[] }> {
  const fresh = editsFromHunks(hunks, { kind, path, base })
  const removed = await store.files.replaceFileEdits(store.source, kind, path, [...fresh, ...aside])
  return { kept: fresh, removed }
}

// ---------------------------------------------------------------- a PR

export interface PrCaptureInput extends StoreFor {
  pr: EditWorkspacePr
  /** The head sha riff shows; pending edits are made against it. */
  head: string
  /** Repo-relative, as the diff names it. */
  path: string
  editor: EditorFor
  /** The workspace is busy with another `ge` or an apply; this one waits. */
  onWait?: () => void
  /** Each step, for a toast while it runs. */
  progress?: (step: string) => void
}

export interface PrCaptureDeps extends EditWorkspaceDeps {
  lock?: EditWorkspaceLock
}

/**
 * `ge` on a PR: the edit workspace reset to the head, the file's pending
 * edits made against this head written in, nvim on the file, and what the
 * file then differs from the head by kept as its pending edits. Edits made
 * against another head (or no longer fitting) are kept as they are. The
 * workspace's change is abandoned afterwards, whatever came of nvim.
 */
export async function capturePrEdit(input: PrCaptureInput, deps: PrCaptureDeps): Promise<CaptureOutcome> {
  const lock = deps.lock ?? editWorkspaceLock
  return lock.run(editWorkspaceKey(input.pr), async () => {
    input.progress?.("resetting the edit workspace to the head")
    const prepared = await prepareEditWorkspace(input.pr, input.head, deps)
    if (prepared.kind === "no-clone") return prepared
    if (prepared.kind === "failed") return { ...prepared, opened: false }

    const absolute = join(prepared.directory, input.path)
    let outcome: CaptureOutcome
    try {
      const headText = await readText(absolute)
      const baseline = splitLines(headText ?? "")
      const pending = (await input.files.loadEdits(input.source)).filter((e) => e.kind === "pending" && e.path === input.path)
      const current = pending.filter((e) => e.base === input.head)
      const { lines, written, aside: misfit } = writeEditsInto(baseline, current)
      const aside = [...pending.filter((e) => e.base !== input.head), ...misfit]
      if (written.length > 0) await writeFile(absolute, joinLines(lines, headText === null || headText.endsWith("\n")))

      const hunks = await captureEdit(absolute, input.editor(absolute, prepared.directory), { baseline: headText ?? "" })
      const { kept, removed } = await keep(input, "pending", input.path, input.head, hunks, aside)
      outcome = { kind: "kept", path: input.path, kept, removed }
    } catch (error) {
      outcome = failedWith(error)
    }

    const notAbandoned = await releaseEditWorkspace(prepared.directory, deps)
    if (notAbandoned && outcome.kind === "kept") return { ...outcome, warning: notAbandoned }
    return outcome
  }, { onWait: input.onWait })
}

// ---------------------------------------------------------------- local mode

export interface LocalCaptureInput extends StoreFor {
  /** Repo-relative, as the diff names it. */
  path: string
  editor: EditorFor
  /** `@` is one of the reviewed changes: whether to start a new change for the edits. */
  confirmNewChange: () => Promise<boolean>
  /** After `jj new`: reload the review, so the diff shows the new `@`. */
  reload: () => Promise<void>
}

export interface LocalCaptureDeps {
  /** Runs a command in `cwd`; never throws. */
  exec: EditWorkspaceDeps["exec"]
  /** Where riff runs; the repo's root is found from here. */
  cwd: string
}

interface WorkingCopy {
  vcs: "jj" | "git"
  root: string
  /** `@`'s change id (jj) or HEAD's sha (git). */
  base: string
  /** jj only: `@` holds nothing yet. */
  empty: boolean
}

const isStale = (result: { stdout: string; stderr: string }) => /working copy is stale|not updated since operation/i.test(result.stderr + result.stdout)

async function workingCopy(deps: LocalCaptureDeps): Promise<WorkingCopy | { failed: string }> {
  const readAt = () => deps.exec(["jj", "log", "--no-graph", "-r", "@", "-T", 'change_id ++ " " ++ empty'], deps.cwd)
  let jj = await readAt()
  // A stale jj working copy fails every jj read; falling through to git would mark the edits against a
  // HEAD jj never moves, so it is updated first, and one it cannot update is said, not guessed past.
  if (jj.code !== 0 && isStale(jj)) {
    const updated = await deps.exec(["jj", "workspace", "update-stale"], deps.cwd)
    if (updated.code !== 0) return { failed: `the working copy is stale: ${failureReason("jj workspace update-stale", updated)}` }
    jj = await readAt()
    if (jj.code !== 0) return { failed: `the working copy is stale: ${failureReason("jj log", jj)}` }
  }
  if (jj.code === 0) {
    const [base, empty] = jj.stdout.trim().split(" ")
    const root = await deps.exec(["jj", "workspace", "root"], deps.cwd)
    return { vcs: "jj", root: root.code === 0 ? root.stdout.trim() : deps.cwd, base: base ?? "", empty: empty === "true" }
  }
  const head = await deps.exec(["git", "rev-parse", "--show-toplevel", "HEAD"], deps.cwd)
  if (head.code !== 0) return { failed: (head.stderr || jj.stderr).trim() || "not a jj or git repository" }
  const [root, sha] = head.stdout.trim().split("\n")
  return { vcs: "git", root: root ?? deps.cwd, base: sha ?? "", empty: false }
}

/**
 * `ge` in local mode: nvim on the working copy's file, and what it changes
 * there kept as hand edits made in `@`. When `@` is one of the reviewed
 * changes (it holds work and no hand edits yet) the reader is asked first
 * whether to `jj new`, so the hand edits sit in a change of their own. The
 * file's earlier hand edits in this `@` are taken out for the baseline, so
 * the capture is the file's whole set, as a PR's pending edits are.
 */
export async function captureLocalEdit(input: LocalCaptureInput, deps: LocalCaptureDeps): Promise<CaptureOutcome> {
  let at = await workingCopy(deps)
  if ("failed" in at) return { kind: "failed", reason: at.failed, opened: false }

  const all = await input.files.loadEdits(input.source)
  const handIn = (base: string) => all.filter((e) => e.kind === "hand" && e.base === base)
  if (at.vcs === "jj" && !at.empty && handIn(at.base).length === 0) {
    if (await input.confirmNewChange()) {
      const created = await deps.exec(["jj", "new"], at.root)
      if (created.code !== 0) return { kind: "failed", reason: failureReason("jj new", created), opened: false }
      await input.reload()
      at = await workingCopy(deps)
      if ("failed" in at) return { kind: "failed", reason: at.failed, opened: false }
    }
  }

  const absolute = join(at.root, input.path)
  try {
    const text = await readText(absolute)
    const fileHand = all.filter((e) => e.kind === "hand" && e.path === input.path)
    const { lines, taken } = takeEditsOut(splitLines(text ?? ""), fileHand.filter((e) => e.base === at.base))
    // Hand edits of an earlier change are its marks, not this capture's; one that no longer reads as recorded is forgotten here.
    const aside = fileHand.filter((e) => e.base !== at.base)
    const baseline = taken.length > 0 ? joinLines(lines, text?.endsWith("\n") ?? true) : undefined
    const hunks = await captureEdit(absolute, input.editor(absolute, at.root), { baseline })
    const { kept, removed } = await keep(input, "hand", input.path, at.base, hunks, aside)
    return { kind: "kept", path: input.path, kept, removed }
  } catch (error) {
    return failedWith(error)
  }
}

/** The toast a capture ends with, or null for one that kept and dropped nothing. */
export function captureToast(outcome: CaptureOutcome): { message: string; variant: "info" | "success" | "error" } | null {
  switch (outcome.kind) {
    case "kept": {
      const n = outcome.kept.length
      const message =
        n > 0
          ? `${n} edit${n === 1 ? "" : "s"} kept in ${outcome.path}`
          : outcome.removed.length > 0
            ? `Edits in ${outcome.path} dropped`
            : null
      if (outcome.warning) return { message: `${message ?? "Nothing kept"} — ${outcome.warning}`, variant: "error" }
      return message ? { message, variant: n > 0 ? "success" : "info" } : null
    }
    case "failed":
      return { message: `${outcome.opened ? "Edit not kept" : "Edit not opened"}: ${outcome.reason}`, variant: "error" }
    case "no-clone":
      return null
  }
}
