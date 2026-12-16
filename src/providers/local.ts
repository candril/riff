import { $ } from "bun"
import type { PrCommit } from "./github/types"
import { gitSidesOf, type GitBase } from "./git-target"
import { commandText } from "./command"

export type VcsType = "git" | "jj" | "none"

let vcsProbe: Promise<VcsType> | null = null

/**
 * Detect which version control system is in use.
 *
 * Memoized: every local-diff entry point starts by asking, and the answer
 * costs two process spawns that can't change under a running session.
 */
export function detectVcs(): Promise<VcsType> {
  vcsProbe ??= probeVcs()
  return vcsProbe
}

async function probeVcs(): Promise<VcsType> {
  try {
    // Check for jj first (it also has .git)
    const jjResult = await $`jj root`.quiet().nothrow()
    if (jjResult.exitCode === 0) {
      return "jj"
    }
  } catch {
    // jj not installed or not a jj repo
  }

  try {
    const gitResult = await $`git rev-parse --git-dir`.quiet().nothrow()
    if (gitResult.exitCode === 0) {
      return "git"
    }
  } catch {
    // git not installed or not a git repo
  }

  return "none"
}

/**
 * Get diff for local changes
 */
export async function getLocalDiff(target?: string): Promise<string> {
  const vcs = await detectVcs()

  if (vcs === "none") {
    throw new Error("Not in a git or jj repository")
  }

  if (vcs === "jj") {
    return getJjDiff(target)
  }

  return getGitDiff(target)
}

/**
 * The working copy a target names, or null for a revision.
 *
 * No target is this workspace's `@`. Another jj workspace's working copy is
 * `name@` — jj's own spelling, which is why riff does not take a bare
 * workspace name: a bookmark can be called the same thing, and the `@` is
 * what tells them apart. A working copy is reviewed the way plain `riff`
 * reviews its own, as the topic from trunk; a revision is reviewed alone.
 */
export function workingCopyOf(target?: string): string | null {
  if (!target) return "@"
  return /^[\w.-]*@$/.test(target) ? target : null
}

/**
 * `trunk()..R` where R is the work in progress: `@` itself, or `@-` while `@`
 * is empty (an agent's `jj new` on top of it). That is what plain `riff`
 * reviews, live, so such a target is dropped (undefined) and the review
 * follows `@` as new commits land; a fixed R would stop at the commit it
 * named. Any other target comes back as it was.
 */
export async function liveTargetOf(
  target: string | undefined,
  exec: (argv: string[]) => Promise<{ code: number; stdout: string }>
): Promise<string | undefined> {
  if (!target) return target
  const head = /^trunk\(\)\.\.([\w.@/+-]+)$/.exec(target.trim())?.[1]
  if (!head) return target
  if (head === "@") return undefined
  // One after the other: the first snapshots the working copy, and two jj commands snapshotting at once fork the op log.
  const wc = await exec(["jj", "log", "--no-graph", "-r", "@", "-T", 'change_id ++ " " ++ empty ++ " " ++ parents.map(|p| p.change_id()).join(",") ++ "\\n"'])
  const named = await exec(["jj", "log", "--no-graph", "--ignore-working-copy", "-r", head, "-T", 'change_id ++ "\\n"'])
  if (named.code !== 0 || wc.code !== 0) return target
  const ids = named.stdout.trim().split("\n")
  if (ids.length !== 1 || !ids[0]) return target
  const [at, empty, parents] = wc.stdout.trim().split(" ")
  if (ids[0] === at) return undefined
  if (empty === "true" && parents === ids[0]) return undefined
  return target
}

/** A plain name, or one walked back or forward with - and +: one revision, which riff shows unwrapped. */
function isSingleJjRevision(target: string): boolean {
  return /^[\w.@/+-]+$/.test(target) && !target.includes("..")
}

/**
 * The two revisions a jj review compares. A working copy runs from trunk. A
 * revision runs from its parent, as `jj diff -r` does. A range like
 * `trunk()..R` runs from its head back to where it forked: the newest commits
 * outside it that it was written on. For `trunk()..R` that is
 * `fork_point(trunk() | R)`: `trunk()` itself once R has merged the current
 * trunk in, otherwise the last trunk commit R saw, so a branch trunk has
 * moved past since, one that merged an older trunk in, or one with several
 * roots still shows only its own work. The parents of its roots would not do:
 * several roots have several, and a merge of trunk was written on trunk's
 * newer commit, not on the root's parent. `fork_point` settles the rare
 * boundary of incomparable commits on one revision, since `jj file show`
 * takes exactly one.
 *
 * An empty range (R already in trunk) has no head and no fork point, and jj
 * refuses a revset that names no revision, so both sides fall back to one
 * revision and the diff between them is empty.
 */
export function jjSidesOf(target?: string): { base: string; head: string; live: boolean } {
  const workingCopy = workingCopyOf(target)
  if (workingCopy) return { base: "trunk()", head: workingCopy, live: true }
  if (isSingleJjRevision(target!)) return { base: `${target}-`, head: target!, live: false }
  const range = `(${target})`
  // Only a plain head: `trunk()..R | X` is `(trunk()..R) | X`, whose head is not R.
  const fromTrunk = /^trunk\(\)\.\.([^|&~]+)$/.exec(target!)
  if (fromTrunk && !fromTrunk[1]!.includes("..")) {
    const base = `fork_point(trunk() | (${fromTrunk[1]}))`
    return { base, head: `coalesce(heads(${range}), ${base})`, live: false }
  }
  return {
    base: `coalesce(fork_point(heads(parents(${range}) ~ ${range})), trunk())`,
    head: `coalesce(heads(${range}), trunk())`,
    live: false,
  }
}

/**
 * Get diff using jj
 * Uses default context (3 lines) - expand functionality shows more on demand
 */
async function getJjDiff(target?: string): Promise<string> {
  const workingCopy = workingCopyOf(target)
  if (workingCopy) {
    return await commandText(["jj", "diff", "--git", "--from", "trunk()", "--to", workingCopy])
  }

  // `jj diff -r` on a merge diffs against its parents merged, which no single old revision holds.
  if (isSingleJjRevision(target!)) return await commandText(["jj", "diff", "--git", "-r", target!])

  // Not `jj diff -r`: it refuses a range trunk's own commits run through ("revsets with gaps"), which any branch
  // that merged trunk in is, and the combined view must be the same two sides the file reads use.
  const { base, head } = jjSidesOf(target)
  return await commandText(["jj", "diff", "--git", "--from", base, "--to", head])
}

/**
 * Get diff using git
 * Uses default context (3 lines) - expand functionality shows more on demand
 */
async function getGitDiff(target?: string): Promise<string> {
  if (!target) {
    // Uncommitted changes (staged + unstaged)
    let result = await commandText(["git", "diff"])
    if (!result.trim()) {
      // Try staged changes
      result = await commandText(["git", "diff", "--cached"])
    }
    if (!result.trim()) {
      // Try diff against HEAD (for committed but unpushed)
      result = await commandText(["git", "diff", "HEAD"])
    }
    return result
  }

  if (target.startsWith("branch:")) {
    const branch = target.slice(7)
    return await commandText(["git", "diff", `${branch}...HEAD`])
  }

  // Commit or range
  return await commandText(["git", "diff", target])
}

/**
 * Get branch/bookmark info for display in header.
 * Returns something like "my-feature → main" for jj/git.
 * 
 * For jj:
 * - If current change has a bookmark: "bookmark → trunk"
 * - Otherwise: "change-id (description) → trunk" or just "change-id → trunk"
 * 
 * For git:
 * - If on a branch: "branch → main/master"
 * - If detached: "commit-sha → main/master"
 */
export async function getBranchInfo(target?: string): Promise<string | null> {
  const vcs = await detectVcs()

  try {
    if (vcs === "jj") {
      return await getJjBranchInfo(workingCopyOf(target) ?? "@")
    }

    if (vcs === "git") {
      return await getGitBranchInfo()
    }
  } catch {
    // Ignore errors
  }

  return null
}

/**
 * Get branch info for jj repositories
 */
async function getJjBranchInfo(workingCopy: string): Promise<string | null> {
  // One template per revset rather than one call per field — the working
  // copy's bookmark, change id and description all come out of the same log.
  const workingCopyTemplate =
    'bookmarks.map(|b| b.name()).join(", ") ++ "\\x00" ++ change_id.shortest(6) ++ "\\x00" ++ description.first_line()'

  const [workingCopyResult, trunkResult, nearestResult, aheadResult] = await Promise.all([
    $`jj log -r ${workingCopy} --no-graph -T ${workingCopyTemplate}`.quiet().nothrow(),
    $`jj log -r 'trunk()' --no-graph -T 'bookmarks.map(|b| b.name()).join(", ")'`.quiet().nothrow(),
    // The nearest bookmark behind the working copy: in jj you commit onto a
    // bookmark rather than onto its tip, so `@` usually carries none and the
    // branch you are on is a change or two back.
    $`jj log -r ${`heads(::${workingCopy} & bookmarks())`} --no-graph -T 'bookmarks.map(|b| b.name()).join(", ") ++ "\n"'`
      .quiet()
      .nothrow(),
    $`jj log -r ${`heads(::${workingCopy} & bookmarks())..${workingCopy}`} --no-graph -T '"x"'`.quiet().nothrow(),
  ])

  const [currentBookmark = "", changeId = "", desc = ""] = (
    workingCopyResult.exitCode === 0 ? workingCopyResult.text() : ""
  ).split("\x00").map((field) => field.trim())
  const trunk = trunkResult.exitCode === 0 ? trunkResult.text().trim() : ""

  // Another workspace's review says whose working copy it is: two riffs on
  // two agents' workspaces are otherwise the same header.
  const elsewhere = workingCopy === "@" ? "" : `${workingCopy} `

  // If current change has a bookmark, use that
  if (currentBookmark) {
    if (trunk && currentBookmark !== trunk) {
      return `${elsewhere}${currentBookmark} → ${trunk}`
    }
    return `${elsewhere}${currentBookmark}`
  }

  // No bookmark here, but one behind: name that, and say how far past it
  // the working copy has got. A change id is not a branch anybody thinks in.
  const nearest = (nearestResult.exitCode === 0 ? nearestResult.text() : "")
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean)
    .pop()
  if (nearest) {
    const ahead = aheadResult.exitCode === 0 ? aheadResult.text().trim().length : 0
    const current = elsewhere + (ahead > 0 ? `${nearest} +${ahead}` : nearest)
    // Nothing but trunk behind you is not a branch you are "on top of" —
    // it is trunk, and however many changes you have written since.
    if (nearest === trunk) return current
    return trunk ? `${current} → ${trunk}` : current
  }

  if (!changeId) {
    return trunk ? `${elsewhere}→ ${trunk}` : null
  }

  // Format: "change-id (description)" or just "change-id"
  const current = elsewhere + (desc ? `${changeId} (${truncate(desc, 30)})` : changeId)

  if (trunk) {
    return `${current} → ${trunk}`
  }
  return current
}

/**
 * Get branch info for git repositories
 */
async function getGitBranchInfo(): Promise<string | null> {
  // Get current branch name
  const branchResult = await $`git branch --show-current`.quiet().nothrow()
  const currentBranch = branchResult.exitCode === 0 ? branchResult.text().trim() : ""

  // Get main/master branch name
  const mainCheck = await $`git rev-parse --verify main`.quiet().nothrow()
  const baseBranch = mainCheck.exitCode === 0 ? "main" : "master"

  if (currentBranch) {
    // On a named branch
    if (currentBranch !== baseBranch) {
      return `${currentBranch} → ${baseBranch}`
    }
    return currentBranch
  }

  // Detached HEAD - get short commit hash
  const headResult = await $`git rev-parse --short HEAD`.quiet().nothrow()
  const head = headResult.exitCode === 0 ? headResult.text().trim() : ""

  if (head) {
    return `${head} → ${baseBranch}`
  }

  return null
}

/**
 * Truncate a string with ellipsis
 */
function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str
  return str.slice(0, maxLen - 1) + "…"
}

/**
 * Get description of what we're diffing
 */
export async function getDiffDescription(target?: string): Promise<string> {
  const vcs = await detectVcs()

  if (vcs === "jj") {
    const workingCopy = workingCopyOf(target)
    if (workingCopy) {
      // Get current change description, or fall back to branch description
      try {
        const desc = await $`jj log -r ${workingCopy} --no-graph -T description`.text()
        return desc.trim() || "Changes since trunk"
      } catch {
        return "Changes since trunk"
      }
    }
    return `Revision: ${target}`
  }

  if (!target) {
    return "Uncommitted changes"
  }

  if (target.startsWith("branch:")) {
    return `Changes from ${target.slice(7)}`
  }

  return `Diff: ${target}`
}

/**
 * Get full file content from working directory or a specific revision
 * Returns the "new" version of the file (after changes)
 */
export async function getFileContent(
  filename: string,
  target?: string
): Promise<string | null> {
  const vcs = await detectVcs()

  if (vcs === "none") {
    return null
  }

  try {
    if (vcs === "jj") {
      return await getJjFileContent(filename, target)
    }
    return await getGitFileContent(filename, target)
  } catch {
    return null
  }
}

/**
 * Get file content using jj
 */
export async function getJjFileContent(filename: string, target?: string): Promise<string> {
  if (!target) {
    // The working copy is the new side of a local diff, and it is right
    // there: a read beats spawning `jj file show` for the same bytes, and
    // this runs whenever the cursor lands in a file (spec 080).
    const file = Bun.file(filename)
    if (await file.exists()) {
      return await file.text()
    }

    const result = await $`jj file show ${filename}`.quiet().nothrow()
    if (result.exitCode !== 0) {
      throw new Error(`File not found: ${filename}`)
    }
    return result.text()
  }

  return await commandText(["jj", "file", "show", filename, "-r", jjSidesOf(target).head])
}

export async function getJjOldFileContent(filename: string, target?: string): Promise<string> {
  return await commandText(["jj", "file", "show", filename, "-r", jjSidesOf(target).base])
}

/** The new side of a git review: the working tree whenever the diff runs to it. */
export async function getGitFileContent(filename: string, target?: string): Promise<string> {
  const head = target ? gitSidesOf(target).head : null
  if (head === null) {
    // Try working directory first (includes uncommitted changes)
    const file = Bun.file(filename)
    if (await file.exists()) {
      return await file.text()
    }
    // Fall back to HEAD
    return await commandText(["git", "show", `HEAD:${filename}`])
  }

  return await commandText(["git", "show", `${head}:${filename}`])
}

// A two-dot or single-revision base already names a revision and passes through as is. A three-dot
// diff is measured from where the two ends last met, so its old line numbers count from there;
// either tip is the wrong version of the file whenever its side has moved on since.
export async function resolveGitBase(base: GitBase): Promise<string> {
  if ("rev" in base) return base.rev
  const [from, to] = base.mergeBaseOf
  const mergeBase = (await commandText(["git", "merge-base", from, to])).trim()
  return mergeBase || from
}

export async function getGitOldFileContent(filename: string, target?: string): Promise<string> {
  const base = target ? await resolveGitBase(gitSidesOf(target).base) : "HEAD"
  return await commandText(["git", "show", `${base}:${filename}`])
}

/**
 * Get the "old" version of a file (before changes)
 * For local diffs, this is HEAD or parent commit
 */
export async function getOldFileContent(
  filename: string,
  target?: string
): Promise<string | null> {
  const vcs = await detectVcs()

  if (vcs === "none") {
    return null
  }

  try {
    if (vcs === "jj") {
      return await getJjOldFileContent(filename, target)
    }

    return await getGitOldFileContent(filename, target)
  } catch {
    return null
  }
}

// ============================================================================
// Local Commit Enumeration
// ============================================================================

/**
 * The files that changed between two commits, for "what moved since I last
 * looked" (spec 069). Empty when either commit is not in the local object
 * store — a PR riff has only fetched the diff of has no history to compare.
 */
export async function filesChangedBetween(from: string, to: string): Promise<Set<string>> {
  if (!from || !to || from === to) return new Set()
  try {
    const out = await $`git diff --name-only ${from} ${to}`.quiet().text()
    return new Set(out.trim().split("\n").filter(Boolean))
  } catch {
    return new Set()
  }
}

/**
 * List commits in the local diff range.
 * Returns commits in newest-first order matching PrCommit shape.
 */
export async function getLocalCommits(target?: string): Promise<PrCommit[]> {
  const vcs = await detectVcs()

  if (vcs === "jj") {
    return getJjCommits(target)
  }
  if (vcs === "git") {
    return getGitCommits(target)
  }
  return []
}

/**
 * Get commits from jj between trunk and working copy
 */
async function getJjCommits(target?: string): Promise<PrCommit[]> {
  try {
    const workingCopy = workingCopyOf(target)
    const revset = workingCopy ? `trunk()..${workingCopy}` : target!
    // Use template to get structured output (NUL-separated fields, newline-separated records)
    const template = 'commit_id.short(7) ++ "\\x00" ++ description.first_line() ++ "\\x00" ++ author.name() ++ "\\x00" ++ author.timestamp().utc().format("%Y-%m-%dT%H:%M:%SZ") ++ "\\x00" ++ if(empty, "empty", "") ++ "\\n"'
    const result = await $`jj log -r ${revset} --no-graph -T ${template}`.quiet().nothrow()
    if (result.exitCode !== 0) return []

    return parseJjCommits(result.text())
  } catch {
    return []
  }
}

/** What jj calls a change with nothing in it, and one nobody has named. */
export const EMPTY_CHANGE = "(empty)"
export const UNDESCRIBED_CHANGE = "(no description set)"

export function parseJjCommits(text: string): PrCommit[] {
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha = "", message = "", author = "", date = "", empty = ""] = line.split("\x00")
      return {
        sha,
        message: message || UNDESCRIBED_CHANGE,
        author,
        date,
        empty: empty === "empty",
      }
    })
}

export function parseGitCommits(text: string): PrCommit[] {
  return text
    .split("\x01")
    .filter((record) => record.trim())
    .map((record) => {
      const [head = "", ...rest] = record.split("\n")
      const [sha = "", message = "", author = "", date = ""] = head.split("\x00")
      return { sha, message, author, date, empty: rest.every((line) => !line.trim()) }
    })
}

/**
 * Get commits from git in the diff range
 */
async function getGitCommits(target?: string): Promise<PrCommit[]> {
  try {
    let range: string
    if (target) {
      if (target.startsWith("branch:")) {
        range = `${target.slice(7)}..HEAD`
      } else if (target.includes("..")) {
        range = target
      } else {
        // Single commit — just that one
        range = `${target}~1..${target}`
      }
    } else {
      // Default: commits on current branch not on main/master
      // Try main first, fall back to master
      const mainCheck = await $`git rev-parse --verify main`.quiet().nothrow()
      const baseBranch = mainCheck.exitCode === 0 ? "main" : "master"
      range = `${baseBranch}..HEAD`
    }

    // \x01 starts a record and the file names follow it, which is how a
    // commit that changed nothing is told apart from one that did — in one
    // process rather than a diff-tree per commit.
    const format = "%x01%h%x00%s%x00%an%x00%aI"
    const result = await $`git log ${range} --format=${format} --name-only --diff-merges=first-parent`.quiet().nothrow()
    if (result.exitCode !== 0) return []

    return parseGitCommits(result.text())
  } catch {
    return []
  }
}

/**
 * Fetch the diff for a specific local commit
 */
/**
 * What a span of commits did, from the oldest one's parent to the newest
 * (spec 078) — the cumulative diff, not the patches concatenated.
 */
export async function getLocalCommitRangeDiff(oldest: string, newest: string): Promise<string> {
  const vcs = await detectVcs()

  if (vcs === "jj") {
    const result = await $`jj diff --git --from ${`${oldest}-`} --to ${newest}`.quiet().nothrow()
    if (result.exitCode !== 0) return ""
    return result.text()
  }

  const result = await $`git diff ${`${oldest}^`} ${newest}`.quiet().nothrow()
  if (result.exitCode !== 0) return ""
  return result.text()
}

export async function getLocalCommitDiff(sha: string, target?: string): Promise<string> {
  const vcs = await detectVcs()

  if (vcs === "jj") {
    // For jj, the sha is a short commit id
    const result = await $`jj diff --git -r ${sha}`.quiet().nothrow()
    if (result.exitCode !== 0) return ""
    return result.text()
  }

  // git: show just the diff for that commit
  const result = await $`git show ${sha} --format= --patch`.quiet().nothrow()
  if (result.exitCode !== 0) return ""
  return result.text()
}
