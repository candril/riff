import type { AppState } from "../state"
import { runCommand } from "../providers/review-head"
import { reviewKeyOf } from "../storage/review-key"
import { sourceDirectory } from "../storage/review-key-resolve"
import { findRepoRoot } from "../storage/resolve"

/**
 * The checkout a keyed local review reads, whose opencode session its
 * `/opencode` goes to: the repo root riff runs in, or the workspace a
 * `name@` source names. Null for a PR, or local changes riff could not key.
 */
export async function localReviewDirectory(state: Pick<AppState, "appMode" | "source">): Promise<string | null> {
  if (state.appMode !== "local" || !reviewKeyOf(state.source)) return null
  const root = (await findRepoRoot()) ?? process.cwd()
  return sourceDirectory(state.source, root, runCommand)
}
