/**
 * The opencode sessions riff offers when `/opencode` has none chosen for the
 * review key yet (spec 121): for a PR every session cardo weighs, for local
 * changes the latest ones in the checkout. Each is read back from opencode's
 * server, which drops the gone and the archived and fills in the title and
 * the last activity cardo may not know.
 */

import { sessionCandidatesFor, type SessionCandidate, type SessionCandidates } from "../../providers/opencode/cardo"
import { directorySessions, sessionInfo, type PickableSession } from "../../providers/opencode/transport-server"

/** Where the sessions are looked for: a PR's url, or a local review's checkout. */
export type CandidateTarget = { prUrl: string } | { directory: string }

export interface CandidateDeps {
  cardo: (prUrl: string) => Promise<SessionCandidates>
  info: (sessionID: string) => Promise<PickableSession | null>
  inDirectory: (directory: string) => Promise<PickableSession[]>
}

export const liveCandidateDeps: CandidateDeps = {
  cardo: (prUrl) => sessionCandidatesFor(prUrl),
  info: (sessionID) => sessionInfo(sessionID),
  inDirectory: (directory) => directorySessions(directory),
}

export async function gatherCandidates(target: CandidateTarget, deps: CandidateDeps = liveCandidateDeps): Promise<SessionCandidates> {
  if ("directory" in target) {
    const found = await deps.inDirectory(target.directory).catch(() => [])
    return { candidates: found.map((info) => ({ ...info, reasons: ["directory"] })), checkouts: [target.directory] }
  }
  const { candidates, checkouts } = await deps.cardo(target.prUrl).catch(() => ({ candidates: [], checkouts: [] }))
  const live = await Promise.all(
    candidates.map(async (candidate): Promise<SessionCandidate | null> => {
      const info = await deps.info(candidate.sessionID).catch(() => null)
      return info ? { ...candidate, directory: info.directory, title: info.title || candidate.title, updated: info.updated || candidate.updated } : null
    })
  )
  return { candidates: live.filter((one): one is SessionCandidate => one !== null), checkouts }
}
