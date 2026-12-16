/**
 * The checkout a file riff hands to an editor opens in, so the editor's
 * language servers find a project root: on a PR with a clone, riff's edit
 * workspace reset to the head (spec 122) and readied like `ge`'s; otherwise
 * the repo riff runs in, when it holds what riff shows. Paths are joined to
 * its root, never to riff's own directory, so riff started in a
 * subdirectory still opens the real file. No checkout means a snapshot.
 */

import { join } from "node:path"
import type { AppState } from "../../state"
import { editWorkspaceKey, editWorkspaceLock, type EditWorkspaceLock } from "../edits/workspace-lock"
import { prepareEditWorkspace, releaseEditWorkspace, type EditWorkspaceDeps } from "../edits/workspace"
import type { ExecOutcome } from "../agent-threads/start-session"

export interface CheckoutDeps {
  /** Runs a command in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
  exists: (path: string) => boolean
  /** Where riff runs. */
  cwd: string
  /** File mode names files relative to riff's directory, not a repo's root. */
  filesMode?: boolean
  /** The PR's edit workspace, absent where riff has none to prepare. */
  editWorkspace?: EditWorkspaceDeps & { lock?: EditWorkspaceLock }
}

export interface Checkout {
  root: string
  /** It is riff's edit workspace, whose change goes once the editor closes. */
  editWorkspace: boolean
}

type StateView = Pick<AppState, "appMode" | "prInfo">

/** The jj workspace root, else the git toplevel, of riff's directory. */
export async function repoRoot(deps: Pick<CheckoutDeps, "exec" | "cwd">): Promise<string | null> {
  const jj = await deps.exec(["jj", "workspace", "root", "--ignore-working-copy"], deps.cwd)
  if (jj.code === 0 && jj.stdout.trim()) return jj.stdout.trim()
  const git = await deps.exec(["git", "rev-parse", "--show-toplevel"], deps.cwd)
  return git.code === 0 && git.stdout.trim() ? git.stdout.trim() : null
}

/**
 * riff's own checkout, when it shows the revision riff does: local mode
 * always, a PR only at its head, since another revision would put unrelated
 * lines under the diff's line numbers.
 */
async function ownCheckout(state: StateView, head: string, deps: CheckoutDeps): Promise<Checkout | null> {
  if (deps.filesMode) return { root: deps.cwd, editWorkspace: false }
  const root = (await repoRoot(deps)) ?? deps.cwd
  if (state.appMode !== "pr") return { root, editWorkspace: false }
  if (!head) return null
  const at = await deps.exec(["git", "rev-parse", "HEAD"], root)
  return at.code === 0 && at.stdout.trim() === head ? { root, editWorkspace: false } : null
}

const isFork = (prInfo: NonNullable<AppState["prInfo"]>) =>
  Boolean((prInfo.headRepoOwner && prInfo.headRepoOwner !== prInfo.owner) || (prInfo.headRepoName && prInfo.headRepoName !== prInfo.repo))

export interface WithCheckoutOptions {
  /**
   * The editor runs inside `body` (not in a tmux window): the edit workspace
   * stays locked until it closes and its change is abandoned then, as `ge`'s is.
   */
  holds: boolean
  /** The edit workspace could not be prepared; riff's own checkout is tried next. */
  onFailed?: (reason: string) => void
  /** Each step, for a toast while it runs. */
  progress?: (step: string) => void
}

/**
 * Runs `body` with the checkout to open files in, or null when there is
 * none and a snapshot is all there is.
 */
export async function withCheckout<T>(
  state: StateView,
  head: string,
  deps: CheckoutDeps,
  body: (checkout: Checkout | null) => Promise<T>,
  opts: WithCheckoutOptions,
): Promise<T> {
  const { prInfo } = state
  const workspace = deps.editWorkspace
  if (state.appMode === "pr" && prInfo && head && workspace && !isFork(prInfo)) {
    const pr = { owner: prInfo.owner, repo: prInfo.repo, headRef: prInfo.headRef }
    const lock = workspace.lock ?? editWorkspaceLock
    const ran = await lock.run(editWorkspaceKey(pr), async () => {
      opts.progress?.("resetting the edit workspace to the head")
      const prepared = await prepareEditWorkspace(pr, head, workspace)
      if (prepared.kind === "no-clone") return null
      if (prepared.kind === "failed") {
        opts.onFailed?.(prepared.reason)
        return null
      }
      try {
        return { value: await body({ root: prepared.directory, editWorkspace: true }) }
      } finally {
        if (opts.holds) await releaseEditWorkspace(prepared.directory, workspace)
      }
    })
    if (ran) return ran.value
  }
  return body(await ownCheckout(state, head, deps))
}

/** The first of `candidates` that is a file in `checkout`, as an absolute path. */
export function fileIn(checkout: Checkout | null, candidates: readonly string[], deps: Pick<CheckoutDeps, "exists">): string | null {
  if (!checkout) return null
  for (const candidate of candidates) {
    const absolute = join(checkout.root, candidate)
    if (deps.exists(absolute)) return absolute
  }
  return null
}

export const NO_CHECKOUT = "no checkout: opened a snapshot, no LSP"
