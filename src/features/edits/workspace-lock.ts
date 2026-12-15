/**
 * riff's edit workspace serves one `ge` or one apply at a time (spec 122):
 * both reset its `@`, and a second run would pull the first's change out
 * from under it. Runs for the same repo (`owner/repo`) queue; other repos
 * run freely. The lock holds within this riff process only.
 */

export interface EditWorkspaceLockOptions {
  /** Called once when `fn` has to wait for a run already holding the workspace. */
  onWait?: () => void
}

export function createEditWorkspaceLock() {
  const tails = new Map<string, Promise<unknown>>()

  return {
    /** Whether a run holds the repo's edit workspace now. */
    busy: (repo: string): boolean => tails.has(repo),
    async run<T>(repo: string, fn: () => Promise<T>, options: EditWorkspaceLockOptions = {}): Promise<T> {
      const before = tails.get(repo)
      if (before) options.onWait?.()
      const run = (before ?? Promise.resolve()).catch(() => {}).then(fn)
      const tail = run.catch(() => {})
      tails.set(repo, tail)
      try {
        return await run
      } finally {
        if (tails.get(repo) === tail) tails.delete(repo)
      }
    },
  }
}

export type EditWorkspaceLock = ReturnType<typeof createEditWorkspaceLock>

/** The lock every `ge` and apply in this process shares. */
export const editWorkspaceLock: EditWorkspaceLock = createEditWorkspaceLock()

export const editWorkspaceKey = (pr: { owner: string; repo: string }) => `${pr.owner}/${pr.repo}`

export function editWorkspaceBusy(repo: string): boolean {
  return editWorkspaceLock.busy(repo)
}

export function withEditWorkspace<T>(repo: string, fn: () => Promise<T>, options: EditWorkspaceLockOptions = {}): Promise<T> {
  return editWorkspaceLock.run(repo, fn, options)
}
