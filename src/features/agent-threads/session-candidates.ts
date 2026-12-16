/**
 * The opencode sessions riff offers when `/opencode` has none chosen for the
 * review key yet (spec 121): for a PR every session cardo weighs, and those
 * in the reader's checkouts of the PR cardo does not know; for local changes
 * the latest ones anywhere in the repo or its other workspaces, from every
 * opencode server running here. Each is read back from opencode's server,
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
  /** The sessions in a checkout or any directory inside it. */
  inDirectory: (directory: string) => Promise<PickableSession[]>
  /** For local changes: the sessions in the repo, any directory inside it, or any other jj workspace or git worktree of it; `inDirectory` when left out. */
  inRepo?: (directory: string) => Promise<PickableSession[]>
  /** The reader's checkouts with the PR's head at `@` or `@-`; none when left out. */
  prCheckouts?: (pr: Pick<PrHead, "owner" | "repo" | "headRef" | "fork">) => Promise<string[]>
}

/** The roots of every jj workspace, else every git worktree, of the repo at `directory`; the directory alone when neither says. */
export async function checkoutRoots(directory: string): Promise<string[]> {
  const jj = await runQuiet(["jj", "workspace", "list", "--ignore-working-copy", "-T", 'self.root() ++ "\\n"'], directory)
  if (jj) return withDirectory(jj.split("\n"), directory)
  const git = await runQuiet(["git", "worktree", "list", "--porcelain"], directory)
  if (git) return withDirectory(git.split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length)), directory)
  return [directory]
}

const withDirectory = (roots: string[], directory: string) => [...new Set([directory, ...roots.map((root) => root.trim()).filter(Boolean)])]

async function runQuiet(argv: string[], cwd: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "ignore", stdin: "ignore" })
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return code === 0 && text.trim() ? text : null
  } catch {
    return null
  }
}

export const liveCandidateDeps: CandidateDeps = {
  cardo: (prUrl) => sessionCandidatesFor(prUrl),
  info: (sessionID) => sessionInfo(sessionID),
  inDirectory: (directory) => directorySessions([directory]),
  inRepo: async (directory) => directorySessions(await checkoutRoots(directory)),
  prCheckouts: (pr) => findPrCheckouts(pr),
}

export async function gatherCandidates(target: CandidateTarget, deps: CandidateDeps = liveCandidateDeps): Promise<SessionCandidates> {
  if ("directory" in target) {
    const found = await (deps.inRepo ?? deps.inDirectory)(target.directory).catch(() => [])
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
