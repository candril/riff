/**
 * `ga` in local mode (spec 122, P3): `jj absorb` moves the hand edits out
 * of `@` into the reviewed changes that last touched their lines. Offered
 * only when `@` holds the hand edits and nothing else, above the reviewed
 * stack, which is what `ge`'s `jj new` leaves; absorbing a reviewed change
 * of its own into its parents would rewrite the very stack under review.
 */

import { $ } from "bun"
import { splitLines } from "../../utils/line-diff"
import { deleteEdit as deleteStoredEdit } from "../../storage/edits"
import { editPlacement } from "./drift"
import type { EditsState } from "./state"
import type { Edit } from "./types"

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type JjRunner = (args: string[]) => Promise<CommandResult>

export function jjIn(cwd?: string): JjRunner {
  return async (args) => {
    const command = $`jj ${args}`.quiet().nothrow()
    const result = await (cwd ? command.cwd(cwd) : command)
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() }
  }
}

/** jj in the process's directory, the checkout the local provider reads too. */
export const liveJj: JjRunner = jjIn()

/** The reviewed stack below `@`, as local mode reviews `trunk()..@`. */
export const ABSORB_INTO = "trunk()..@-"

export const ABSORB_ARGS = ["absorb", "--from", "@", "--into", ABSORB_INTO, "--color", "never"] as const

async function jjText(run: JjRunner, args: string[]): Promise<string> {
  const result = await run(args)
  if (result.exitCode !== 0) throw new Error(result.stderr.trim() || `jj ${args[0]} exited with ${result.exitCode}`)
  return result.stdout
}

/**
 * `current` with each hand edit taken back out, bottom first so the lines
 * above stay where they are: what the file read before the edits. Null when
 * an edit's lines are not in the file, so it cannot be told apart.
 */
export function withoutHandEdits(current: string, edits: readonly Edit[]): string | null {
  const lines = splitLines(current)
  const placed: Array<{ edit: Edit; start: number; count: number }> = []
  for (const edit of edits) {
    const at = editPlacement(edit, lines)
    if (at.kind === "lost") return null
    placed.push({ edit, start: at.startLine, count: edit.after.length })
  }
  placed.sort((a, b) => b.start - a.start)
  for (const { edit, start, count } of placed) lines.splice(start - 1, count, ...edit.before)
  return lines.join("\n")
}

const sameText = (a: string | null, b: string | null) => (a === null || b === null ? a === b : splitLines(a).join("\n") === splitLines(b).join("\n"))

export type AbsorbGuard = { ok: true; change: string } | { ok: false; reason: string }

/**
 * Whether `@` is a change of the hand edits' own above the reviewed stack:
 * the hand edits were made in it, the stack below it is not empty, and
 * every file it changes reads, with the hand edits taken out, as its parent
 * has it.
 */
export async function absorbGuard(run: JjRunner, handEdits: readonly Edit[]): Promise<AbsorbGuard> {
  if (handEdits.length === 0) return { ok: false, reason: "No hand edits to absorb" }
  const change = (await jjText(run, ["log", "-r", "@", "--no-graph", "--color", "never", "-T", "change_id"])).trim()
  const mine = handEdits.filter((edit) => edit.base === change)
  if (mine.length === 0) return { ok: false, reason: "The hand edits are not in @: absorb what is in @ yourself" }
  const below = await jjText(run, ["log", "-r", ABSORB_INTO, "--no-graph", "--color", "never", "-T", '"x"'])
  if (!below.trim()) return { ok: false, reason: "No reviewed change below @ to absorb into" }
  const files = splitLines(await jjText(run, ["diff", "-r", "@", "--name-only", "--color", "never"]))
  for (const path of files) {
    const edits = mine.filter((edit) => edit.path === path)
    if (edits.length === 0) return { ok: false, reason: `@ changes ${path} beyond the hand edits` }
    const [current, parent] = await Promise.all([fileAt(run, "@", path), fileAt(run, "@-", path)])
    if (current === null || !sameText(withoutHandEdits(current, edits), parent)) {
      return { ok: false, reason: `@ changes ${path} beyond the hand edits` }
    }
  }
  return { ok: true, change }
}

async function fileAt(run: JjRunner, rev: string, path: string): Promise<string | null> {
  const result = await run(["file", "show", "-r", rev, "--", `root-file:${JSON.stringify(path)}`])
  return result.exitCode === 0 ? result.stdout : null
}

/** The `change commit description` lines absorb lists under "Absorbed changes into N revisions:". */
export function absorbedInto(stderr: string): string[] {
  const lines = stderr.split("\n")
  const start = lines.findIndex((line) => /^Absorbed changes into/.test(line))
  if (start < 0) return []
  const listed: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break
    listed.push(line.trim())
  }
  return listed
}

/**
 * The hand edits absorb took out of `@`: those made in the change absorbed
 * from whose lines `@` no longer carries. `@` may be a new change by now
 * (absorb abandons an emptied one), so what is left is read off `@` whatever
 * it is.
 */
export async function handEditsThatLeft(run: JjRunner, handEdits: readonly Edit[], change: string): Promise<Edit[]> {
  const mine = handEdits.filter((edit) => edit.base === change)
  const now = (await jjText(run, ["log", "-r", "@", "--no-graph", "--color", "never", "-T", "change_id"])).trim()
  if (now !== change) return mine
  const remaining = new Set(splitLines(await jjText(run, ["diff", "-r", "@", "--name-only", "--color", "never"])))
  const left: Edit[] = []
  for (const path of new Set(mine.map((edit) => edit.path))) {
    const edits = mine.filter((edit) => edit.path === path)
    if (!remaining.has(path)) {
      left.push(...edits)
      continue
    }
    const [current, parent] = await Promise.all([fileAt(run, "@", path), fileAt(run, "@-", path)])
    for (const edit of edits) {
      // Still in @ when taking it back out of @ moves the file towards @-; gone when its lines now come from @- itself.
      const inParent = parent !== null && editPlacement(edit, splitLines(parent)).kind !== "lost"
      const inCurrent = current !== null && editPlacement(edit, splitLines(current)).kind !== "lost"
      if (inParent || !inCurrent) left.push(edit)
    }
  }
  return left
}

export interface AbsorbCommandDeps {
  getState: () => { appMode: string; source: string }
  edits: Pick<EditsState, "list" | "drop">
  toast: { show(message: string, type?: "success" | "error" | "info"): void }
  refresh: () => Promise<void>
  render: () => void
  run?: JjRunner
  deleteEdit?: (source: string, id: string) => Promise<void>
}

/**
 * `ga` and the palette's Absorb hand edits: absorb, say where the edits
 * went and that `jj undo` takes it back, reload the review, and forget the
 * marks of hand edits that are no longer in `@`. False where it did nothing.
 */
export async function runAbsorbHandEdits(deps: AbsorbCommandDeps): Promise<boolean> {
  if (deps.getState().appMode !== "local") return false
  const run = deps.run ?? liveJj
  try {
    const hand = deps.edits.list().filter((edit) => edit.kind === "hand")
    const guard = await absorbGuard(run, hand)
    if (!guard.ok) {
      deps.toast.show(guard.reason, "info")
      return false
    }
    const result = await run([...ABSORB_ARGS])
    if (result.exitCode !== 0) {
      deps.toast.show(`jj absorb failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`, "error")
      return false
    }
    const into = absorbedInto(`${result.stderr}\n${result.stdout}`)
    const left = await handEditsThatLeft(run, hand, guard.change)
    const source = deps.getState().source
    await Promise.all(left.map((edit) => (deps.deleteEdit ?? deleteStoredEdit)(source, edit.id)))
    deps.edits.drop(left.map((edit) => edit.id))
    deps.toast.show(absorbToast(into), into.length > 0 ? "success" : "info")
    await deps.refresh()
    return true
  } catch (error) {
    deps.toast.show(`Absorb failed: ${error instanceof Error ? error.message : error}`, "error")
    return false
  } finally {
    deps.render()
  }
}

export function absorbToast(into: readonly string[]): string {
  if (into.length === 0) return "jj absorb moved nothing: no reviewed change owns those lines"
  const names = into.map((line) => line.split(/\s+/).slice(2).join(" ") || line.split(/\s+/)[0]!)
  return `Absorbed into ${into.length === 1 ? names[0] : `${into.length} changes: ${names.join(", ")}`} · jj undo reverts it`
}
