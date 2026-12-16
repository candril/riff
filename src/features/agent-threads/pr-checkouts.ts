/**
 * The reader's checkouts of a PR that cardo may not know (spec 121): jj
 * workspaces of the local clone whose `@`, or `@-`, carries the PR's head
 * branch. cardo only learns a checkout's bookmark when a session lives in
 * it, so a session that works on the PR from another directory leaves its
 * checkout unknown to cardo, and the picker would start a new workspace
 * beside one that already has the PR.
 */

import { findLocalClone } from "../../storage/resolve"
import { liveStarterDeps, type ExecOutcome, type PrHead } from "./start-session"

export interface PrCheckoutDeps {
  findClone: (owner: string, repo: string) => Promise<string | null>
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
}

const liveDeps: PrCheckoutDeps = { findClone: findLocalClone, exec: liveStarterDeps.exec }

const revsetString = (value: string) => JSON.stringify(value)

/** The head as bookmarked here or as last fetched from origin, and the commits right on top of it. */
export function checkoutRevset(headRef: string): string {
  const head = `(bookmarks(exact:${revsetString(headRef)}) | remote_bookmarks(exact:${revsetString(headRef)}, exact:"origin"))`
  return `working_copies() & (${head} | ${head}+)`
}

/** `name@ other@ ` per line, as the `working_copies` keyword prints them. */
export function parseWorkingCopies(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.endsWith("@")).map((word) => word.slice(0, -1))
}

/** `name\troot` per line. */
export function parseWorkspaceRoots(text: string): Map<string, string> {
  const roots = new Map<string, string>()
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t")
    if (tab > 0) roots.set(line.slice(0, tab), line.slice(tab + 1).trim())
  }
  return roots
}

/**
 * Never throws; nothing found is no checkouts. `--ignore-working-copy`
 * reads what each workspace last recorded rather than snapshotting the
 * clone's own working copy from riff.
 */
export async function findPrCheckouts(
  pr: Pick<PrHead, "owner" | "repo" | "headRef" | "fork">,
  deps: PrCheckoutDeps = liveDeps
): Promise<string[]> {
  // A fork's branch is not origin's: a bookmark of that name here is some other work.
  if (pr.fork || !pr.headRef) return []
  const clone = await deps.findClone(pr.owner, pr.repo).catch(() => null)
  if (!clone) return []
  const [onHead, workspaces] = await Promise.all([
    deps.exec(["jj", "log", "--ignore-working-copy", "--no-graph", "-r", checkoutRevset(pr.headRef), "-T", 'working_copies ++ "\\n"'], clone),
    deps.exec(["jj", "workspace", "list", "--ignore-working-copy", "-T", 'name ++ "\\t" ++ root ++ "\\n"'], clone),
  ])
  if (onHead.code !== 0 || workspaces.code !== 0) return []
  const roots = parseWorkspaceRoots(workspaces.stdout)
  const found = parseWorkingCopies(onHead.stdout).map((name) => roots.get(name)).filter((root): root is string => Boolean(root))
  return [...new Set(found)]
}
