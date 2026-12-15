/**
 * Applying a PR's pending edits as one batch in riff's edit workspace
 * (spec 122, P1 Applying): fetch, start at the head on origin, write the
 * edits that place, then absorb them into your own stack or make one commit
 * on top of someone else's, confirm, push. Every jj call goes through
 * `exec`, so a test sees the argv in order and no jj runs.
 *
 * A failed step stops the batch and leaves the workspace as it is, for
 * `jj op log` there. Only a push the reader declines is undone: the
 * workspace goes back to the operation before the batch, so the bookmark
 * is where origin has it and the next apply is not refused for it.
 */

import { join } from "node:path"
import {
  failureReason,
  headRevision,
  prepareWorkspace,
  type ExecOutcome,
  type PrHead,
  type SessionStarterDeps,
} from "../agent-threads/start-session"
import { placeEdits, type Placed, type Unplaced } from "./placement"
import type { Edit } from "./types"

export const EDITS_COMMIT_MESSAGE = "riff: edits from review"

/** The PR as apply needs it. */
export interface ApplyTarget extends Pick<PrHead, "owner" | "repo" | "number" | "url" | "headRef" | "fork"> {
  /** Your own PR: absorbed into its commits. Someone else's: one commit on top. */
  own: boolean
}

export interface PushCommit {
  changeId: string
  description: string
}

/** What the push would send, for the confirm. */
export interface PushPlan {
  own: boolean
  bookmark: string
  commits: PushCommit[]
  /** Your own PR: the commit holding what absorb could not place, if one is left. */
  remainder: PushCommit | null
  /** Checkouts cardo lists on the bookmark; absorb leaves them stale. */
  staleCheckouts: string[]
  placed: Placed[]
  unplaced: Unplaced[]
}

export interface ApplyDeps extends Pick<SessionStarterDeps, "findClone" | "exec" | "exists" | "progress"> {
  readFile: (path: string) => Promise<string | null>
  writeFile: (path: string, text: string) => Promise<void>
  /** Checkouts on the bookmark other than riff's; asked only on your own PR. */
  checkouts: () => Promise<string[]>
  /** Asks the reader to push; resolves true for yes. */
  confirm: (plan: PushPlan) => Promise<boolean>
}

export type ApplyOutcome =
  | { kind: "no-clone" }
  | { kind: "failed"; reason: string; unplaced: Unplaced[] }
  | { kind: "nothing-applies"; unplaced: Unplaced[] }
  | { kind: "declined"; plan: PushPlan }
  | { kind: "pushed"; plan: PushPlan }

export const editWorkspaceName = (repo: string) => `${repo}-riff-edits`

const revsetString = (value: string) => JSON.stringify(value)
const localBookmark = (bookmark: string) => `bookmarks(exact:${revsetString(bookmark)})`

const COMMIT_LINE = 'change_id.short(8) ++ "\\t" ++ description.first_line() ++ "\\n"'

function parseCommits(stdout: string): PushCommit[] {
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [changeId = "", ...rest] = line.split("\t")
      return { changeId, description: rest.join("\t") }
    })
}

function groupByPath(edits: readonly Edit[]): Map<string, Edit[]> {
  const byPath = new Map<string, Edit[]>()
  for (const edit of edits) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit])
  return byPath
}

export async function applyEdits(target: ApplyTarget, edits: readonly Edit[], deps: ApplyDeps): Promise<ApplyOutcome> {
  const workspace = await prepareWorkspace(target, editWorkspaceName(target.repo), deps)
  if (workspace.kind === "no-clone") return workspace
  if (workspace.kind === "failed") return { kind: "failed", reason: workspace.reason, unplaced: [] }
  const { directory, reused } = workspace
  const bookmark = target.headRef

  const run = (argv: string[]) => deps.exec(["jj", ...argv], directory)
  const stop = (step: string, result: ExecOutcome, unplaced: Unplaced[] = []): ApplyOutcome => ({
    kind: "failed",
    reason: failureReason(step, result),
    unplaced,
  })
  const commitIds = async (revset: string) => {
    const result = await run(["log", "--no-graph", "-r", revset, "-T", 'commit_id ++ "\\n"'])
    return { result, ids: result.stdout.split("\n").filter(Boolean) }
  }

  if (reused) {
    // Absorb in another checkout rewrites what this workspace's `@` sits on.
    const updated = await run(["workspace", "update-stale"])
    if (updated.code !== 0) return stop("jj workspace update-stale", updated)
  }

  deps.progress(`checking ${bookmark} against origin`)
  const remote = await commitIds(headRevision(target))
  if (remote.result.code !== 0) return stop("jj log", remote.result)
  const head = remote.ids[0]
  if (!head || remote.ids.length !== 1) return { kind: "failed", reason: `${bookmark} is not on origin`, unplaced: [] }
  const local = await commitIds(localBookmark(bookmark))
  if (local.result.code !== 0) return stop("jj log", local.result)
  if (local.ids.length > 0 && (local.ids.length !== 1 || local.ids[0] !== head)) {
    return { kind: "failed", reason: `${bookmark} is not where ${bookmark}@origin is: someone has unpushed work on it`, unplaced: [] }
  }
  if (local.ids.length === 0) {
    const tracked = await run(["bookmark", "track", `${bookmark}@origin`])
    if (tracked.code !== 0) return stop("jj bookmark track", tracked)
  }

  const before = await run(["op", "log", "--no-graph", "-n", "1", "-T", 'id ++ "\\n"'])
  if (before.code !== 0) return stop("jj op log", before)
  const restorePoint = before.stdout.trim()

  deps.progress(`starting at ${bookmark}@origin`)
  const started = await run(["new", headRevision(target)])
  if (started.code !== 0) return stop("jj new", started)

  deps.progress(`placing ${edits.length} edit${edits.length === 1 ? "" : "s"}`)
  const placed: Placed[] = []
  const unplaced: Unplaced[] = []
  for (const [path, fileEdits] of groupByPath(edits)) {
    const file = join(directory, path)
    const placement = placeEdits(await deps.readFile(file), fileEdits, head)
    placed.push(...placement.placed)
    unplaced.push(...placement.unplaced)
    if (placement.placed.length > 0) await deps.writeFile(file, placement.text)
  }
  if (placed.length === 0) return { kind: "nothing-applies", unplaced }

  const described = await run(["describe", "-m", EDITS_COMMIT_MESSAGE])
  if (described.code !== 0) return stop("jj describe", described, unplaced)

  let tip = "@"
  if (target.own) {
    deps.progress("absorbing into your commits")
    const absorbed = await run(["absorb", "--from", "@", "--into", `trunk()..${localBookmark(bookmark)}`])
    if (absorbed.code !== 0) return stop("jj absorb", absorbed, unplaced)
    const empty = await run(["log", "--no-graph", "-r", "@", "-T", 'empty ++ "\\n"'])
    if (empty.code !== 0) return stop("jj log", empty, unplaced)
    if (empty.stdout.trim() === "true") {
      const abandoned = await run(["abandon", "@"])
      if (abandoned.code !== 0) return stop("jj abandon", abandoned, unplaced)
      tip = "@-"
    }
  }

  deps.progress(`moving ${bookmark}`)
  const moved = await run(["bookmark", "set", bookmark, "-r", tip])
  if (moved.code !== 0) return stop("jj bookmark set", moved, unplaced)

  const listed = await run(["log", "--no-graph", "-r", `${headRevision(target)}..${localBookmark(bookmark)}`, "-T", COMMIT_LINE])
  if (listed.code !== 0) return stop("jj log", listed, unplaced)
  const commits = parseCommits(listed.stdout)
  const remainder = tip === "@" ? (commits.find((c) => c.description === EDITS_COMMIT_MESSAGE) ?? commits[0] ?? null) : null
  const plan: PushPlan = {
    own: target.own,
    bookmark,
    commits,
    remainder: target.own ? remainder : null,
    staleCheckouts: target.own ? await deps.checkouts().catch(() => []) : [],
    placed,
    unplaced,
  }

  deps.progress("waiting for your yes to push")
  if (!(await deps.confirm(plan))) {
    const restored = await run(["op", "restore", restorePoint])
    if (restored.code !== 0) return stop("jj op restore", restored, unplaced)
    return { kind: "declined", plan }
  }

  deps.progress(`pushing ${bookmark}`)
  const pushed = await run(["git", "push", "-b", `exact:${bookmark}`])
  if (pushed.code !== 0) return stop("jj git push", pushed, unplaced)

  if (tip === "@") {
    const fresh = await run(["new"])
    if (fresh.code !== 0) return stop("jj new", fresh, unplaced)
  }
  return { kind: "pushed", plan }
}
