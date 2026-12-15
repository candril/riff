import { homedir } from "os"
import { join } from "path"

/**
 * What a review is filed under once riff knows its line of work: the repo
 * and the bookmark (or git branch) the change sits on. A PR and the local
 * changes on its bookmark are the same work, so `riff <pr-url>` and `riff`
 * in the workspace read and write the same comments, agent threads and
 * chat. Before a bookmark exists the work is named by the change id of its
 * first change, which jj keeps across rewrites, and filed under the
 * bookmark once one appears.
 */
export interface ReviewKey {
  owner: string
  repo: string
  /** The bookmark or branch, or `change-<id>` while there is none. */
  name: string
}

export const CHANGE_PREFIX = "change-"

export const changeKeyName = (changeId: string) => `${CHANGE_PREFIX}${changeId}`

/** `~/.riff`. HOME is read on each call, ahead of Bun's `homedir()`, which caches it at startup. */
export function riffHome(home?: string): string {
  return join(home ?? (process.env.HOME || homedir()), ".riff")
}

/** `owner-repo`, lowercased: GitHub names are case-insensitive, and a link and a remote may spell them differently. */
export const repoSegment = (owner: string, repo: string) => `${owner}-${repo}`.toLowerCase()

/** A bookmark may hold `/`; encoded, it stays one directory and two names never meet. */
export const nameSegment = (name: string) => encodeURIComponent(name)

/** `~/.riff/<owner>-<repo>/<bookmark>`: the one place a review's shared files live, whichever checkout opened it. */
export function reviewKeyDir(key: ReviewKey, home?: string): string {
  return join(riffHome(home), repoSegment(key.owner, key.repo), nameSegment(key.name))
}

/** `owner/repo@bookmark`, as riff names a keyed review to a person or an agent. */
export const describeKey = (key: ReviewKey) => `${key.owner}/${key.repo}@${key.name}`

/**
 * The key each source resolved to in this process. A source riff never
 * resolved (file mode outside a repo, a fork's PR, tests that do not ask)
 * keeps the layout it always had.
 */
const keys = new Map<string, ReviewKey>()

export function setReviewKey(source: string, key: ReviewKey | null): void {
  if (key) keys.set(source, key)
  else keys.delete(source)
}

export function reviewKeyOf(source: string): ReviewKey | null {
  return keys.get(source) ?? null
}

/** For tests, which register keys for sources other tests reuse. */
export function clearReviewKeys(): void {
  keys.clear()
}
