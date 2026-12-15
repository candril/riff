/**
 * riff's edit workspace for a repo (spec 122): `<clone>/../agents/<repo>-riff-edits`,
 * a jj workspace riff alone works in, so neither `ge` nor apply ever moves
 * the `@` of a workspace an opencode session or the reader works in. It is
 * found or added as spec 121 adds a session's (`start-session.ts`), and
 * serves one `ge` or one apply at a time.
 */

import { dirname, join } from "node:path"
import type { ExecOutcome } from "../agent-threads/start-session"

export interface EditWorkspaceDeps {
  findClone: (owner: string, repo: string) => Promise<string | null>
  /** Runs a command in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
  exists: (path: string) => boolean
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
  const said = (result.stderr || result.stdout).trim().split("\n").filter(Boolean).at(-1)
  return { kind: "failed", reason: `${step} failed${said ? `: ${said}` : ` (exit ${result.code})`}` }
}

async function remoteHead(pr: EditWorkspacePr, cwd: string, deps: EditWorkspaceDeps): Promise<string | null> {
  const result = await deps.exec(["jj", "log", "--no-graph", "-r", originHead(pr), "-T", "commit_id"], cwd)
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
  const root = await deps.exec(["jj", "workspace", "root", "--name", "default"], found)
  if (root.code !== 0) return failure("jj workspace root", root)
  const clone = root.stdout.trim() || found

  if ((await remoteHead(pr, clone, deps)) !== head) {
    const fetched = await deps.exec(["jj", "git", "fetch"], clone)
    if (fetched.code !== 0) return failure("jj git fetch", fetched)
    const now = await remoteHead(pr, clone, deps)
    if (now === null) return { kind: "failed", reason: `${pr.headRef} is not on origin` }
    if (now !== head) return { kind: "failed", reason: `${pr.headRef} moved on origin since riff loaded it; refresh (gr) first` }
  }

  const directory = editWorkspaceDir(clone, pr.repo)
  if (!deps.exists(directory)) {
    const added = await deps.exec(
      ["jj", "workspace", "add", "--name", editWorkspaceName(pr.repo), "-r", originHead(pr), directory],
      clone
    )
    if (added.code !== 0) return failure("jj workspace add", added)
    return { kind: "ready", directory }
  }

  // Another workspace's operation can leave this one stale; `jj new` refuses then.
  await deps.exec(["jj", "workspace", "update-stale"], directory)
  const reset = await deps.exec(["jj", "new", originHead(pr)], directory)
  if (reset.code !== 0) return failure("jj new", reset)
  return { kind: "ready", directory }
}

/** The edits live in the store, not in the workspace: what `ge` wrote there goes. */
export async function releaseEditWorkspace(directory: string, deps: Pick<EditWorkspaceDeps, "exec">): Promise<string | null> {
  const abandoned = await deps.exec(["jj", "abandon", "@"], directory)
  return abandoned.code === 0 ? null : failure("jj abandon", abandoned).reason
}

/**
 * One user of the edit workspace at a time, in this riff: a `ge` or an apply
 * that finds it busy waits for the one before it, and `onWait` lets it say so.
 */
export function createWorkspaceLock() {
  let tail: Promise<void> = Promise.resolve()
  // Counted when a user arrives, not when it gets in, so one arriving behind another always waits.
  let users = 0

  return {
    busy: () => users > 0,
    async run<T>(work: () => Promise<T>, onWait?: () => void): Promise<T> {
      if (users > 0) onWait?.()
      users++
      const previous = tail
      let release!: () => void
      tail = new Promise<void>((resolve) => (release = resolve))
      await previous
      try {
        return await work()
      } finally {
        users--
        release()
      }
    },
  }
}

export type WorkspaceLock = ReturnType<typeof createWorkspaceLock>

/** The lock every `ge` and apply in this process shares. */
export const editWorkspaceLock: WorkspaceLock = createWorkspaceLock()
