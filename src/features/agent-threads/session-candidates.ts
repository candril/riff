/**
 * The opencode sessions riff offers when `/opencode` has none chosen for the
 * review key yet (spec 121): for a PR every session cardo weighs, and those
 * in the reader's checkouts of the PR cardo does not know; for local changes
 * the latest ones in the checkout. Each is read back from opencode's server,
 * which drops the gone and the archived and fills in the title and the last
 * activity cardo may not know.
 */

import { sessionCandidatesFor, type SessionCandidate, type SessionCandidates } from "../../providers/opencode/cardo"
import { directorySessions, sessionInfo, type PickableSession } from "../../providers/opencode/transport-server"
import { findPrCheckouts } from "./pr-checkouts"
import type { PrHead } from "./start-session"

/** Where the sessions are looked for: a PR's url, with its head where riff knows it, or a local review's checkout. */
export type CandidateTarget = { prUrl: string; pr?: Pick<PrHead, "owner" | "repo" | "headRef" | "fork"> } | { directory: string }

export interface CandidateDeps {
  cardo: (prUrl: string) => Promise<SessionCandidates>
  info: (sessionID: string) => Promise<PickableSession | null>
  inDirectory: (directory: string) => Promise<PickableSession[]>
  /** The reader's checkouts with the PR's head at `@` or `@-`; none when left out. */
  prCheckouts?: (pr: Pick<PrHead, "owner" | "repo" | "headRef" | "fork">) => Promise<string[]>
}

export const liveCandidateDeps: CandidateDeps = {
  cardo: (prUrl) => sessionCandidatesFor(prUrl),
  info: (sessionID) => sessionInfo(sessionID),
  inDirectory: (directory) => directorySessions(directory),
  prCheckouts: (pr) => findPrCheckouts(pr),
}

export async function gatherCandidates(target: CandidateTarget, deps: CandidateDeps = liveCandidateDeps): Promise<SessionCandidates> {
  if ("directory" in target) {
    const found = await deps.inDirectory(target.directory).catch(() => [])
    return { candidates: found.map((info) => ({ ...info, reasons: ["directory"] })), checkouts: [target.directory] }
  }
  const [{ candidates, checkouts }, local] = await Promise.all([
    deps.cardo(target.prUrl).catch((): SessionCandidates => ({ candidates: [], checkouts: [] })),
    target.pr && deps.prCheckouts ? deps.prCheckouts(target.pr).catch((): string[] => []) : Promise.resolve<string[]>([]),
  ])
  const live = await Promise.all(
    candidates.map(async (candidate): Promise<SessionCandidate | null> => {
      const info = await deps.info(candidate.sessionID).catch(() => null)
      return info ? { ...candidate, directory: info.directory, title: info.title || candidate.title, updated: info.updated || candidate.updated } : null
    })
  )
  const found = live.filter((one): one is SessionCandidate => one !== null)
  // cardo already lists the sessions of the checkouts it knows.
  const unknown = local.filter((directory) => !checkouts.includes(directory))
  const inCheckouts = (await Promise.all(unknown.map((directory) => deps.inDirectory(directory).catch(() => [])))).flat()
  for (const info of inCheckouts) {
    const known = found.find((one) => one.sessionID === info.sessionID)
    if (known) {
      if (!known.reasons.includes("branch")) known.reasons = [...known.reasons, "branch"]
    } else {
      found.push({ ...info, reasons: ["branch"] })
    }
  }
  return { candidates: found, checkouts: [...checkouts, ...unknown] }
}
