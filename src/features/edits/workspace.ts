/**
 * riff's edit workspace for a repo (spec 122): `<clone>/../agents/<repo>-riff-edits`,
 * a jj workspace riff alone works in, so neither `ge` nor apply ever moves
 * the `@` of a workspace an opencode session or the reader works in. It is
 * found or added as spec 121 adds a session's (`start-session.ts`), and
 * serves one `ge` or one apply at a time.
 */

import { dirname, join } from "node:path"
import { addWorkspace, failureReason, fetchInClone, type ExecOutcome } from "../agent-threads/start-session"
import { jjCloneRoot } from "../../providers/jj-default-root"

export interface EditWorkspaceDeps {
  findClone: (owner: string, repo: string) => Promise<string | null>
  /** Runs a command in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
  exists: (path: string) => boolean
  /** Where riff runs: the workspace a `jj workspace add` is tried from first. */
  cwd?: string
  /** Readies a prepared workspace for language servers (`workspace-dependencies.ts`); its failures are its own. */
  ready?: (directory: string, clone: string) => Promise<unknown>
}

/** The PR as the edit workspace needs it. */
export interface EditWorkspacePr {
  owner: string
  repo: string
  headRef: string
}

/** The head branch on origin, as fetched; a branch with `/` or `-` stays the bookmark it names. */
export const originHead = (pr: Pick<EditWorkspacePr, "headRef">) => `remote_bookmarks(exact:${JSON.stringify(pr.headRef)}, exact:"origin")`

export const editWorkspaceName = (repo: string) => `${repo}-riff-edits`

export function editWorkspaceDir(clone: string, repo: string): string {
  return join(dirname(clone), "agents", editWorkspaceName(repo))
}

export type PrepareOutcome =
  | { kind: "no-clone" }
  | { kind: "failed"; reason: string }
  | { kind: "ready"; directory: string }

function failure(step: string, result: ExecOutcome): { kind: "failed"; reason: string } {
  return { kind: "failed", reason: failureReason(step, result) }
}

async function remoteHead(pr: EditWorkspacePr, cwd: string, deps: EditWorkspaceDeps): Promise<string | null> {
  const result = await deps.exec(["jj", "log", "--ignore-working-copy", "--no-graph", "-r", originHead(pr), "-T", "commit_id"], cwd)
  return result.code === 0 ? result.stdout.trim() || null : null
}

/**
 * The edit workspace with a new empty `@` on the PR's head, which must be
 * `head`, the commit riff shows: the fetch only runs when origin's branch is
 * not it yet, and a branch that moved past it on GitHub stops here, since
 * the reader's edits would be made against lines they are not looking at.
 * A change a failed apply left behind stays where it is; `jj new` leaves it.
 */
export async function prepareEditWorkspace(pr: EditWorkspacePr, head: string, deps: EditWorkspaceDeps): Promise<PrepareOutcome> {
  const found = await deps.findClone(pr.owner, pr.repo)
  if (!found) return { kind: "no-clone" }
  // The clone may itself be one of the agents' workspaces; riff's sits beside the default one.
  const root = await jjCloneRoot(found, deps.exec)
  if ("failed" in root) return { kind: "failed", reason: root.failed }
  const outcome = await prepareIn(root.clone, pr, head, deps)
  if (outcome.kind === "ready") await deps.ready?.(outcome.directory, root.clone)
  return outcome
}

async function prepareIn(clone: string, pr: EditWorkspacePr, head: string, deps: EditWorkspaceDeps): Promise<PrepareOutcome> {
  if ((await remoteHead(pr, clone, deps)) !== head) {
    const fetched = await fetchInClone(clone, deps.exec)
    if (fetched.code !== 0) return failure("jj git fetch", fetched)
    const now = await remoteHead(pr, clone, deps)
    if (now === null) return { kind: "failed", reason: `${pr.headRef} is not on origin` }
    if (now !== head) return { kind: "failed", reason: `${pr.headRef} moved on origin since riff loaded it; refresh (gr) first` }
  }

  const directory = editWorkspaceDir(clone, pr.repo)
  const name = editWorkspaceName(pr.repo)
  const add = async (): Promise<PrepareOutcome> => {
    const added = await addWorkspace(clone, name, originHead(pr), directory, deps)
    return added.code === 0 ? { kind: "ready", directory } : failure("jj workspace add", added)
  }
  if (!deps.exists(directory)) return add()

  // Another workspace's operation can leave this one stale; `jj new` refuses then.
  await deps.exec(["jj", "workspace", "update-stale"], directory)
  const reset = await deps.exec(["jj", "new", originHead(pr)], directory)
  if (reset.code === 0) return { kind: "ready", directory }
  if (deps.exists(join(directory, ".jj"))) return failure("jj new", reset)

  // The directory is there but holds no workspace (a half-made add, a copy):
  // riff's own, with nothing the store does not have, so it is put aside and
  // the workspace added again.
  const moved = await deps.exec(["mv", directory, `${directory}.broken-${Date.now()}`], clone)
  if (moved.code !== 0) return { kind: "failed", reason: `${directory} is not a jj workspace: remove it and press ge again` }
  return add()
}

/** The edits live in the store, not in the workspace: what `ge` wrote there goes. */
export async function releaseEditWorkspace(directory: string, deps: Pick<EditWorkspaceDeps, "exec">): Promise<string | null> {
  // The reader's other workspaces may have rewritten the head while the editor was open.
  await deps.exec(["jj", "workspace", "update-stale"], directory)
  const abandoned = await deps.exec(["jj", "abandon", "@"], directory)
  return abandoned.code === 0 ? null : failure("jj abandon", abandoned).reason
}
