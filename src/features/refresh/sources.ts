/**
 * What a refresh reads from gh, git and riff's own storage, and the one write
 * it makes there. Passed in rather than imported so a test can hold a load
 * open and act while the refresh awaits it.
 */

import { loadPrSession } from "../../providers/github/session"
import { getPendingReview } from "../../providers/github/review"
import { getLocalDiff, getDiffDescription, getBranchInfo, getLocalCommits } from "../../providers/local"
import { loadComments } from "../../storage/comments"
import { loadViewedStatuses, saveVisit } from "../../storage/caches"
import { loadBranchPrReview } from "../branch-pr/review"
import { reviewKeyOf } from "../../storage/review-key"
import { keyLocalReview, liveKeyContext, sourceDirectory } from "../../storage/review-key-resolve"
import { runCommand } from "../../providers/review-head"

export interface RefreshSources {
  loadPrSession: typeof loadPrSession
  getLocalDiff: typeof getLocalDiff
  getDiffDescription: typeof getDiffDescription
  getBranchInfo: typeof getBranchInfo
  getLocalCommits: typeof getLocalCommits
  loadComments: typeof loadComments
  loadViewedStatuses: typeof loadViewedStatuses
  saveVisit: typeof saveVisit
  getPendingReview: typeof getPendingReview
  loadBranchPrReview: typeof loadBranchPrReview
  /**
   * Keys a keyed local review again, for a bookmark that appeared since it
   * was keyed by its change id; true when the key changed and its files moved.
   */
  rekey?: (source: string) => Promise<boolean>
}

async function rekeyLocal(source: string): Promise<boolean> {
  const before = reviewKeyOf(source)
  if (!before) return false
  const cwd = await sourceDirectory(source, process.cwd(), runCommand)
  const after = await keyLocalReview(source, liveKeyContext(cwd))
  return after?.name !== before.name
}

export const liveRefreshSources: RefreshSources = {
  loadPrSession,
  getLocalDiff,
  getDiffDescription,
  getBranchInfo,
  getLocalCommits,
  loadComments,
  loadViewedStatuses,
  saveVisit,
  getPendingReview,
  loadBranchPrReview,
  rekey: rekeyLocal,
}
