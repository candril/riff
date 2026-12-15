/**
 * riff's edit workspace serves one `ge` or one apply at a time (spec 122):
 * both reset its `@`, and a second run would pull the first's change out
 * from under it. Runs for the same repo queue; other repos run freely.
 */

const tails = new Map<string, Promise<unknown>>()

export interface EditWorkspaceLockOptions {
  /** Called once when `fn` has to wait for a run already holding the workspace. */
  onWait?: () => void
}

/** Whether a run holds the repo's edit workspace now. */
export function editWorkspaceBusy(repo: string): boolean {
  return tails.has(repo)
}

export async function withEditWorkspace<T>(repo: string, fn: () => Promise<T>, options: EditWorkspaceLockOptions = {}): Promise<T> {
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
}
