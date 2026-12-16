/**
 * Finding a review's key and bringing what riff stored before under it.
 *
 * A PR is keyed by its head branch, the local changes by the bookmark on `@`
 * or its nearest ancestor in `trunk()..@` (the rule `riff open` uses), or the
 * git branch. Without a bookmark the work is named by the change id of
 * `roots(trunk()..@)`, and moved under the bookmark once one appears.
 *
 * What riff stored under the PR (`gh-owner-repo-N`) or under the workspace's
 * pooled `local` store is moved, once, never copied: comments, agent threads,
 * the chat, the opencode link, marks and panel filters. Viewed state, the
 * visit and the info panel's sections stay per PR (or per workspace): they
 * are about GitHub's view of the PR, not the line of work.
 */

import { existsSync } from "fs"
import { cp, lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "fs/promises"
import { dirname, join, resolve } from "path"
import { loadConfig } from "../config"
import { bookmarkName, githubRepo, jjOriginUrl, nearestBookmark, runCommand, type Exec } from "../providers/review-head"
import { setCheckoutStore } from "./pr-store"
import { findRepoRoot, LOCAL_DIR, localStorageDir } from "./resolve"
import {
  CHANGE_PREFIX,
  changeKeyName,
  repoSegment,
  reviewKeyDir,
  reviewKeyOf,
  riffHome,
  setReviewKey,
  type ReviewKey,
} from "./review-key"

/** The files of a review's store that belong to the line of work, and so move to its key. */
const SHARED_ENTRIES = ["agent-threads", "chat.json", "chat.migrated.json", "opencode.json", "marks.json", "panels.json"]

export interface KeyContext {
  /** The directory riff runs in, or the workspace a `name@` source names. */
  cwd: string
  exec: Exec
  /** Stands in for HOME in tests. */
  home?: string
  /**
   * The `.riff/` folders a PR's comments and caches may sit in: the
   * checkout's, the default jj workspace's, a mapped clone's, the global
   * one. Found from `cwd` when left out.
   */
  bases?: string[]
}

/** The live context: the process's directory, real jj, git and gh. */
export function liveKeyContext(cwd: string = process.cwd()): KeyContext {
  return { cwd, exec: runCommand }
}

export interface LocalKey {
  key: ReviewKey
  bookmark: string | null
  /** The change id of `roots(trunk()..@)`, whose key the bookmark's takes over. */
  changeId: string | null
}

const ownerRepo = (url: string | undefined): { owner: string; repo: string } | null => {
  const named = url ? githubRepo(url) : null
  if (!named) return null
  const [owner, repo] = named.split("/") as [string, string]
  return { owner, repo }
}

/** The key the checkout at `cwd` is on, or null outside a repo, off GitHub, or on nothing riff can name. */
export async function localReviewKey(cwd: string, exec: Exec): Promise<LocalKey | null> {
  if ((await exec(["jj", "root"], cwd)).code === 0) return jjReviewKey(cwd, exec)
  if ((await exec(["git", "rev-parse", "--is-inside-work-tree"], cwd)).code === 0) return gitReviewKey(cwd, exec)
  return null
}

async function jjReviewKey(cwd: string, exec: Exec): Promise<LocalKey | null> {
  const [origin, nearest, roots] = await Promise.all([
    jjOriginUrl(cwd, exec),
    nearestBookmark(cwd, exec),
    exec(["jj", "log", "--color=never", "--no-graph", "-r", "roots(trunk()..@)", "-T", 'change_id ++ "\\n"'], cwd),
  ])
  const repo = ownerRepo(origin)
  if (!repo) return null
  const bookmark = nearest ? bookmarkName(nearest) : null
  // Two roots mean @ merges two lines of work; the first one listed stands for both, as it will on the next launch.
  const changeId = roots.code === 0 ? roots.stdout.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? null : null
  const name = bookmark ?? (changeId ? changeKeyName(changeId) : null)
  return name ? { key: { ...repo, name }, bookmark, changeId } : null
}

async function gitReviewKey(cwd: string, exec: Exec): Promise<LocalKey | null> {
  const [head, remote] = await Promise.all([
    exec(["git", "symbolic-ref", "--quiet", "--short", "HEAD"], cwd),
    exec(["git", "remote", "get-url", "origin"], cwd),
  ])
  const branch = head.code === 0 ? head.stdout.trim() : ""
  const repo = ownerRepo(remote.code === 0 ? remote.stdout.trim() : undefined)
  return branch && repo ? { key: { ...repo, name: branch }, bookmark: branch, changeId: null } : null
}

export interface PrHeadRef {
  owner: string
  repo: string
  number: number
  headRef: string
  /** The repo the head branch lives in, when riff knows it; another owner's is a fork. */
  headRepoOwner?: string
}

/** A PR's key: its head branch. A fork's branch is no bookmark of the reader's, so a fork's PR keeps its own store. */
export function prReviewKey(pr: PrHeadRef): ReviewKey | null {
  if (!pr.headRef) return null
  if (pr.headRepoOwner && pr.headRepoOwner.toLowerCase() !== pr.owner.toLowerCase()) return null
  return { owner: pr.owner, repo: pr.repo, name: pr.headRef }
}

// ---------------------------------------------------------------------------
// The repo's PR index: which bookmark each PR is on, and which bookmarks riff
// already asked GitHub about, so a local review asks at most once.
// ---------------------------------------------------------------------------

interface PrIndex {
  prs: Record<string, string>
  asked: string[]
}

const indexPath = (owner: string, repo: string, home?: string) => join(riffHome(home), repoSegment(owner, repo), "prs.json")

async function readIndex(owner: string, repo: string, home?: string): Promise<PrIndex> {
  try {
    const data = JSON.parse(await readFile(indexPath(owner, repo, home), "utf8")) as Partial<PrIndex>
    return {
      prs: data.prs && typeof data.prs === "object" ? (data.prs as Record<string, string>) : {},
      asked: Array.isArray(data.asked) ? data.asked.filter((a): a is string => typeof a === "string") : [],
    }
  } catch {
    return { prs: {}, asked: [] }
  }
}

async function writeIndex(owner: string, repo: string, index: PrIndex, home?: string): Promise<void> {
  const path = indexPath(owner, repo, home)
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(index, null, 2))
  await rename(temp, path)
}

async function recordPrs(owner: string, repo: string, bookmark: string, numbers: number[], asked: boolean, home?: string) {
  const index = await readIndex(owner, repo, home)
  for (const number of numbers) index.prs[String(number)] = bookmark
  if (asked && !index.asked.includes(bookmark)) index.asked.push(bookmark)
  await writeIndex(owner, repo, index, home).catch(() => {})
}

/** The bookmark riff last saw PR `number` on, from the index. */
export async function indexedPrBookmark(owner: string, repo: string, number: number, home?: string): Promise<string | null> {
  return (await readIndex(owner, repo, home)).prs[String(number)] ?? null
}

// ---------------------------------------------------------------------------
// Moving
// ---------------------------------------------------------------------------

/** Renamed when it can be; across volumes, copied and then removed. */
async function relocate(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true })
  try {
    await rename(from, to)
  } catch {
    await cp(from, to, { recursive: true })
    await rm(from, { recursive: true, force: true })
  }
}

/**
 * Moves `from` to `to`, merging into what is there: a file both hold keeps
 * the newer copy (the same comment or thread, written last on one side).
 * Nothing is left at `from` that could be moved.
 */
export async function moveInto(from: string, to: string): Promise<void> {
  const source = await lstat(from).catch(() => null)
  if (!source) return
  const target = await lstat(to).catch(() => null)
  if (!target) return relocate(from, to)
  if (source.isDirectory() && target.isDirectory()) {
    for (const name of await readdir(from)) await moveInto(join(from, name), join(to, name))
    await rmdir(from).catch(() => {})
    return
  }
  if (source.mtimeMs > target.mtimeMs) {
    await rm(to, { recursive: true, force: true })
    return relocate(from, to)
  }
  await rm(from, { recursive: true, force: true })
}

async function removeIfEmpty(dir: string): Promise<void> {
  const entries = await readdir(dir).catch(() => null)
  if (entries && entries.length === 0) await rmdir(dir).catch(() => {})
}

/** Every `.riff/` riff may have filed this repo's reviews in, the global one included. */
export async function checkoutBases(ctx: KeyContext, owner: string, repo: string): Promise<string[]> {
  if (ctx.bases) return ctx.bases
  const bases = new Set<string>([localStorageDir(ctx.cwd), riffHome(ctx.home)])
  const defaultRoot = await ctx.exec(["jj", "workspace", "root", "--name", "default"], ctx.cwd)
  if (defaultRoot.code === 0 && defaultRoot.stdout.trim()) bases.add(join(defaultRoot.stdout.trim(), ".riff"))
  const config = loadConfig()
  if (config.storage.path) bases.add(resolve(config.storage.path.replace(/^~\//, `${process.env.HOME}/`)))
  const mapped = config.storage.repos[`${owner}/${repo}`]
  if (mapped) bases.add(join(resolve(mapped.replace(/^~\//, `${process.env.HOME}/`)), ".riff"))
  return [...bases]
}

const legacyPrName = (owner: string, repo: string, number: number) => `gh-${owner}-${repo}-${number}`.toLowerCase()

/** The names under `dir` that spell `wanted`, whatever their case: a source keeps the case it was typed in. */
async function entriesNamed(dir: string, wanted: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  return names.filter((name) => name.toLowerCase() === wanted).map((name) => join(dir, name))
}

/** Moves what riff stored under PR `number` into `key`'s store; true when anything was there. */
async function migratePr(key: ReviewKey, number: number, bases: string[], home?: string): Promise<boolean> {
  const to = reviewKeyDir(key, home)
  const wanted = legacyPrName(key.owner, key.repo, number)
  let moved = false
  for (const base of bases) {
    for (const dir of await entriesNamed(join(base, "comments"), wanted)) {
      await moveInto(dir, join(to, "comments"))
      moved = true
    }
    for (const dir of await entriesNamed(base, wanted)) {
      for (const entry of SHARED_ENTRIES) {
        if (!existsSync(join(dir, entry))) continue
        await moveInto(join(dir, entry), join(to, entry))
        moved = true
      }
      await removeIfEmpty(dir)
    }
  }
  return moved
}

/** The PR numbers riff stored something under for this repo and has not moved yet. */
async function legacyPrNumbers(owner: string, repo: string, bases: string[]): Promise<number[]> {
  const pattern = new RegExp(`^${`gh-${owner}-${repo}-`.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`)
  const found = new Set<number>()
  for (const base of bases) {
    for (const dir of [join(base, "comments"), base]) {
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        const match = name.toLowerCase().match(pattern)
        if (!match) continue
        if (dir === base && !SHARED_ENTRIES.some((entry) => existsSync(join(base, name, entry)))) continue
        found.add(Number(match[1]))
      }
    }
  }
  return [...found]
}

/** The workspace's pooled `local` store, which was this checkout's line of work before it had a key. */
async function migrateLocalStore(key: ReviewKey, cwd: string, home?: string): Promise<void> {
  const base = localStorageDir(cwd)
  const to = reviewKeyDir(key, home)
  await moveInto(join(base, "comments", LOCAL_DIR), join(to, "comments"))
  for (const entry of ["marks.json", "panels.json", "chat.json", "agent-threads", "opencode.json"]) await moveInto(join(base, LOCAL_DIR, entry), join(to, entry))
}

/** The PRs GitHub has on `bookmark`, open or not; empty when gh cannot say. */
async function prsOnBookmark(key: ReviewKey, cwd: string, exec: Exec): Promise<number[]> {
  const result = await exec(
    ["gh", "pr", "list", "--head", key.name, "--state", "all", "--json", "number", "--limit", "20", "--repo", `${key.owner}/${key.repo}`],
    cwd
  )
  if (result.code !== 0) return []
  try {
    return (JSON.parse(result.stdout) as Array<{ number?: unknown }>)
      .map((pr) => pr.number)
      .filter((n): n is number => typeof n === "number")
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Keying a source
// ---------------------------------------------------------------------------

/** Sources already migrated in this process, so a reload does not scan again. */
const migrated = new Set<string>()

/** For tests, which key the same source more than once. */
export function forgetMigrations(): void {
  migrated.clear()
}

/**
 * Keys a local review (`local`, a revset, a `name@` workspace) by the line of
 * work at `ctx.cwd` and brings its earlier files under the key: the change
 * id's store once a bookmark names it, the workspace's pooled `local` store,
 * and whatever riff stored under the bookmark's PR before reviews were keyed,
 * the PR found in riff's index or, once per bookmark, asked of GitHub. Null,
 * and nothing registered, where riff cannot name the work.
 */
export async function keyLocalReview(source: string, ctx: KeyContext): Promise<ReviewKey | null> {
  const found = await localReviewKey(ctx.cwd, ctx.exec)
  if (!found) {
    setReviewKey(source, null)
    // Agent threads and the opencode link stay with the checkout, as its comments do.
    setCheckoutStore(source, (await findRepoRoot(ctx.cwd)) ? join(localStorageDir(ctx.cwd), LOCAL_DIR) : null)
    return null
  }
  const { key } = found
  const previous = reviewKeyOf(source)
  setReviewKey(source, key)
  setCheckoutStore(source, null)
  const memo = `${source}\0${key.owner}/${key.repo}\0${key.name}`
  if (migrated.has(memo)) return key
  migrated.add(memo)

  try {
    const keyDir = reviewKeyDir(key, ctx.home)
    if (found.bookmark && found.changeId) await moveInto(reviewKeyDir({ ...key, name: changeKeyName(found.changeId) }, ctx.home), keyDir)
    // A bookmark that appeared while riff ran: the change-id store it was keyed by moves with it.
    if (previous && previous.name !== key.name && previous.name.startsWith(CHANGE_PREFIX)) await moveInto(reviewKeyDir(previous, ctx.home), keyDir)
    await migrateLocalStore(key, ctx.cwd, ctx.home)

    if (found.bookmark) {
      const bases = await checkoutBases(ctx, key.owner, key.repo)
      const legacy = await legacyPrNumbers(key.owner, key.repo, bases)
      if (legacy.length > 0) {
        const index = await readIndex(key.owner, key.repo, ctx.home)
        let numbers = Object.entries(index.prs).filter(([, b]) => b === key.name).map(([n]) => Number(n))
        if (!numbers.some((n) => legacy.includes(n)) && !index.asked.includes(key.name)) {
          numbers = await prsOnBookmark(key, ctx.cwd, ctx.exec)
          await recordPrs(key.owner, key.repo, key.name, numbers, true, ctx.home)
        }
        for (const number of numbers.filter((n) => legacy.includes(n))) await migratePr(key, number, bases, ctx.home)
      }
    }
  } catch {
    // A store that cannot be moved stays where it was; the review opens without it.
  }
  return key
}

/**
 * Keys a PR by its head branch, records which bookmark it is on, and moves
 * what riff stored under the PR before into the key's store. Null, and the
 * PR's own store kept, for a fork's PR.
 */
export async function keyPrReview(source: string, pr: PrHeadRef, ctx: KeyContext): Promise<ReviewKey | null> {
  const key = prReviewKey(pr)
  setReviewKey(source, key)
  if (!key) return null
  const memo = `${source}\0${key.name}`
  if (migrated.has(memo)) return key
  migrated.add(memo)
  try {
    await recordPrs(key.owner, key.repo, key.name, [pr.number], false, ctx.home)
    await migratePr(key, pr.number, await checkoutBases(ctx, key.owner, key.repo), ctx.home)
  } catch {
    // As for a local review: what cannot be moved stays, and the review opens.
  }
  return key
}

/**
 * Keys `gh:owner/repo#N` when riff has no PR data at hand (`riff threads
 * --pr`, `riff comments <pr>`): the bookmark from riff's index, else from
 * GitHub.
 */
export async function keyPrSource(source: string, ctx: KeyContext): Promise<ReviewKey | null> {
  const match = source.match(/^gh:([^/]+)\/([^#]+)#(\d+)$/)
  if (!match) return null
  const [, owner, repo, num] = match as unknown as [string, string, string, string]
  const number = Number(num)
  const indexed = await indexedPrBookmark(owner, repo, number, ctx.home)
  if (indexed) return keyPrReview(source, { owner, repo, number, headRef: indexed }, ctx)
  const result = await ctx.exec(
    ["gh", "pr", "view", String(number), "--repo", `${owner}/${repo}`, "--json", "headRefName,headRepositoryOwner"],
    ctx.cwd
  )
  if (result.code !== 0) return null
  try {
    const pr = JSON.parse(result.stdout) as { headRefName?: string; headRepositoryOwner?: { login?: string } }
    if (!pr.headRefName) return null
    return keyPrReview(source, { owner, repo, number, headRef: pr.headRefName, headRepoOwner: pr.headRepositoryOwner?.login }, ctx)
  } catch {
    return null
  }
}

/** The directory a local source's line of work is read from: a `name@` source's workspace, else `cwd`. */
export async function sourceDirectory(source: string, cwd: string, exec: Exec): Promise<string> {
  const workspace = source.match(/^([\w.-]+)@$/)?.[1]
  if (!workspace) return cwd
  const result = await exec(["jj", "workspace", "root", "--name", workspace], cwd)
  return result.code === 0 && result.stdout.trim() ? result.stdout.trim() : cwd
}
