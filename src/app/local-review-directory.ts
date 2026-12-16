import type { AppState } from "../state"
import { runCommand } from "../providers/review-head"
import { hasReviewStore } from "../storage/pr-store"
import { sourceDirectory } from "../storage/review-key-resolve"
import { findRepoRoot } from "../storage/resolve"

/**
 * The checkout a local review reads, whose opencode session its
 * `/opencode` goes to: the repo root riff runs in, or the workspace a
 * `name@` source names. Null for a PR, or local changes with no store.
 */
export async function localReviewDirectory(state: Pick<AppState, "appMode" | "source">): Promise<string | null> {
  if (state.appMode !== "local" || !hasReviewStore(state.source)) return null
  const root = (await findRepoRoot()) ?? process.cwd()
  return sourceDirectory(state.source, root, runCommand)
}
