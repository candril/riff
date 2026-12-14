/**
 * After the opencode session pushes (spec 121, "After a push"): the PR's head
 * moved, so riff reloads the diff, comments and commits where the reader is,
 * and then settles the PR info, whose checks and merge state GitHub works out
 * only after the push.
 */

import type { PrInfo } from "../../providers/github/types"

export interface AfterPushDeps {
  /** The refresh `gr` runs: diff, comments and commits, keeping the reader's place. */
  refresh: () => Promise<void>
  prInfo: () => PrInfo | null
  settle: (prInfo: PrInfo, from?: "now" | "later") => void
}

/**
 * The handler for `pushed`. A push seen while a reload is under way (a
 * second `git push`, a subagent pushing after the lead) reloads once more
 * after it, never twice at a time.
 */
export function createAfterPush(deps: AfterPushDeps): () => Promise<void> {
  let running: Promise<void> | null = null
  let again = false

  async function run(): Promise<void> {
    do {
      again = false
      await deps.refresh().catch(() => {})
      const prInfo = deps.prInfo()
      // The refresh just fetched the PR; the settler's ladder picks up from its first wait.
      if (prInfo) deps.settle(prInfo, "later")
    } while (again)
  }

  return () => {
    if (running) {
      again = true
      return running
    }
    running = run().finally(() => {
      running = null
    })
    return running
  }
}
