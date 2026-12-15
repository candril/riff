import { join } from "path"
import { sourceToDir } from "./resolve"
import { reviewKeyDir, reviewKeyOf, riffHome } from "./review-key"

export const isPrSource = (source: string): boolean => source.startsWith("gh:")

/**
 * Whether the review has a store of its own, found from any checkout: a
 * keyed review (a bookmark, PR or local) or a PR riff could not key. Agent
 * threads, and the chat as one of them, live only there.
 */
export const hasReviewStore = (source: string): boolean => reviewKeyOf(source) !== null || isPrSource(source)

/** Where a PR's own files sat before reviews were keyed by bookmark: `~/.riff/gh-owner-repo-N`. */
export function legacyPrStoreDir(source: string, home?: string): string {
  if (!isPrSource(source)) throw new Error(`not a PR source: ${source}`)
  return join(riffHome(home), sourceToDir(source))
}

/**
 * A review's own store, whatever directory riff runs from and whatever
 * `storage.*` says: `~/.riff/<owner>-<repo>/<bookmark>` once the review is
 * keyed, so the PR and the local changes on its bookmark share it, and the
 * PR's own `~/.riff/gh-owner-repo-N` for one riff could not key (a fork's).
 * `home` stands in for HOME, so a test can keep its files apart without
 * touching the environment other tests read.
 */
export function reviewStoreDir(source: string, home?: string): string {
  const key = reviewKeyOf(source)
  if (key) return reviewKeyDir(key, home)
  return legacyPrStoreDir(source, home)
}
