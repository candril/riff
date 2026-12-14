import { $ } from "bun"
import { join, dirname, resolve } from "path"
import { homedir } from "os"
import { existsSync } from "fs"
import { loadConfig } from "../config"
import { getCurrentRepoRef } from "../providers/repo"

const LOCAL_STORAGE_DIR = ".riff"
const GLOBAL_STORAGE_DIR = join(homedir(), ".riff")

/** Where every local review's comments live, whatever revset opened it. */
export const LOCAL_DIR = "local"

/**
 * What startup resolved for every source, so later reads of the same source
 * agree with it, including where the reader accepted or refused a guess.
 */
const resolvedStorageDirs = new Map<string, string>()

/**
 * `<repo root>/.riff`, so a review is the same one whether riff (or `riff
 * comments`) runs from the root or three directories down. Falls back to the
 * working directory outside a repo, where there is no root to anchor to.
 */
export function localStorageDir(startPath: string = process.cwd()): string {
  let current = resolve(startPath)
  while (current !== dirname(current)) {
    if (isRepoDir(current)) return join(current, LOCAL_STORAGE_DIR)
    current = dirname(current)
  }
  return join(resolve(startPath), LOCAL_STORAGE_DIR)
}

function expandPath(p: string): string {
  if (p.startsWith("~/")) {
    return join(homedir(), p.slice(2))
  }
  return p
}

export async function findRepoRoot(startPath: string = process.cwd()): Promise<string | null> {
  let current = resolve(startPath)

  while (current !== dirname(current)) {
    if (isRepoDir(current)) return current
    current = dirname(current)
  }

  return isRepoDir(current) ? current : null
}

/**
 * A repository lives here? `.git` is a directory in a normal clone and a file
 * in a worktree or submodule, and `.jj` is always a directory — `existsSync`
 * covers all three, which `Bun.file().exists()` does not: it is false for any
 * directory, so this check failed on every ordinary repo.
 */
function isRepoDir(path: string): boolean {
  return existsSync(join(path, ".git")) || existsSync(join(path, ".jj"))
}

async function isValidRepo(path: string): Promise<boolean> {
  try {
    return isRepoDir(path)
  } catch {
    return false
  }
}

async function getGitRemoteUrl(path: string): Promise<string | null> {
  try {
    const result = await Bun.$`git -C ${path} remote get-url origin`.quiet().text()
    return result.trim()
  } catch {
    return null
  }
}

/** The checkout's GitHub owner/repo, or null when it is not a repo or has no GitHub remote. */
export async function getCurrentRepoInfo(): Promise<{ owner: string; repo: string } | null> {
  return getCurrentRepoRef()
}

async function isCurrentRepo(source: string): Promise<boolean> {
  // Local sources always belong to current repo
  if (!source.startsWith("gh:")) {
    return true
  }

  const match = source.match(/^gh:([^/]+)\/([^#]+)#/)
  if (!match) {
    return true // Can't parse, assume local
  }

  const [, sourceOwner, sourceRepo] = match
  const currentRepo = await getCurrentRepoInfo()

  if (!currentRepo) {
    return false // Not in a git repo, use global storage
  }

  return (
    currentRepo.owner.toLowerCase() === sourceOwner!.toLowerCase() &&
    currentRepo.repo.toLowerCase() === sourceRepo!.toLowerCase()
  )
}

/** The checkout `storage.repos` maps "owner/repo" to, when it is a repo. */
async function findLocalRepoFromConfig(owner: string, repo: string): Promise<string | null> {
  const config = loadConfig()

  const key = `${owner}/${repo}`
  const mappedPath = config.storage.repos[key]

  if (mappedPath) {
    const expanded = expandPath(mappedPath)
    if (await isValidRepo(expanded)) {
      return expanded
    }
  }

  return null
}

async function autoDetectRepoInBasePath(repo: string, basePath: string): Promise<string | null> {
  const expanded = expandPath(basePath)
  const candidatePath = join(expanded, repo)

  if (await isValidRepo(candidatePath)) {
    // A folder that happens to share the name is not the repo; its remote must say so.
    const remote = await getGitRemoteUrl(candidatePath)
    if (remote?.includes(repo)) {
      return candidatePath
    }
  }

  return null
}

/**
 * The reader's own clone of owner/repo, found as storage finds it: the
 * `storage.repos` mapping, the checkout riff runs in when it is that repo,
 * then a folder of the repo's name under `storage.basePath` whose remote
 * names it. A guess under `basePath` is good enough here, since the caller
 * asked the reader before looking.
 */
export async function findLocalClone(owner: string, repo: string): Promise<string | null> {
  const mapped = await findLocalRepoFromConfig(owner, repo)
  if (mapped) return mapped
  if (await isCurrentRepo(`gh:${owner}/${repo}#0`)) {
    const root = await findRepoRoot()
    if (root) return root
  }
  const basePath = loadConfig().storage.basePath
  return basePath ? autoDetectRepoInBasePath(repo, basePath) : null
}

interface RepoResolution {
  path: string
  source: "config" | "workspace" | "configMapping" | "basePath" | "cwd" | "repoRoot" | "global"
  /** A guessed checkout is the reader's to accept before riff writes into it. */
  needsConfirmation: boolean
  /** The checkout itself, without `.riff`, to name it when asking. */
  repoPath?: string
}

function parseSource(source: string): { owner: string; repo: string } | null {
  const match = source.match(/^gh:([^/]+)\/([^#]+)#/)
  if (match) {
    return { owner: match[1]!, repo: match[2]! }
  }
  return null
}

/**
 * The `.riff/` of the jj workspace a `name@` source names, or null when the
 * source is anything else or jj knows no such workspace.
 */
async function workspaceStorageDir(source: string): Promise<string | null> {
  const workspace = source.match(/^([\w.-]+)@$/)?.[1]
  if (!workspace) return null
  const result = await $`jj workspace root --name ${workspace}`.quiet().nothrow()
  if (result.exitCode !== 0) return null
  return join(result.text().trim(), LOCAL_STORAGE_DIR)
}

/**
 * Resolution order:
 * 1. Config storage.path override
 * 2. The jj workspace a `name@` source names
 * 3. Config storage.repos explicit mapping (GitHub PRs)
 * 4. The current checkout, when it is the PR's repo
 * 5. Config storage.basePath auto-detection (needs confirmation)
 * 6. The current checkout, for local sources
 * 7. The repo root above the working directory
 * 8. The global ~/.riff/
 */
async function resolveStorageDir(source: string): Promise<RepoResolution> {
  const config = loadConfig()

  // An explicit path wins over every guess.
  if (config.storage.path) {
    return {
      path: expandPath(config.storage.path),
      source: "config",
      needsConfirmation: false,
    }
  }

  // Another jj workspace's notes live in that workspace. `riff name@` is a
  // view of its working copy, and `riff comments` run there — by the agent
  // whose work it is — reads the same store.
  const workspaceDir = await workspaceStorageDir(source)
  if (workspaceDir) {
    return {
      path: workspaceDir,
      source: "workspace",
      needsConfirmation: false,
      repoPath: dirname(workspaceDir),
    }
  }

  const parsed = parseSource(source)
  if (parsed) {
    const { owner, repo } = parsed

    // The reader said where this repo lives, so no confirmation is needed.
    const mappedRepo = await findLocalRepoFromConfig(owner, repo)
    if (mappedRepo) {
      return {
        path: join(mappedRepo, LOCAL_STORAGE_DIR),
        source: "configMapping",
        needsConfirmation: false,
        repoPath: mappedRepo,
      }
    }

    const isLocal = await isCurrentRepo(source)
    if (isLocal) {
      return {
        path: localStorageDir(),
        source: "cwd",
        needsConfirmation: false,
      }
    }

    // A checkout found by name alone is a guess the reader has to accept.
    if (config.storage.basePath) {
      const autoDetected = await autoDetectRepoInBasePath(repo, config.storage.basePath)
      if (autoDetected) {
        return {
          path: join(autoDetected, LOCAL_STORAGE_DIR),
          source: "basePath",
          needsConfirmation: true,
          repoPath: autoDetected,
        }
      }
    }
  }

  const isLocal = await isCurrentRepo(source)
  if (isLocal) {
    return {
      path: localStorageDir(),
      source: "cwd",
      needsConfirmation: false,
    }
  }

  const repoRoot = await findRepoRoot()
  if (repoRoot) {
    return {
      path: join(repoRoot, LOCAL_STORAGE_DIR),
      source: "repoRoot",
      needsConfirmation: false,
      repoPath: repoRoot,
    }
  }

  // Outside any repo there is no checkout to anchor to.
  return {
    path: GLOBAL_STORAGE_DIR,
    source: "global",
    needsConfirmation: false,
  }
}

/**
 * Resolve a source's storage once at startup, asking the reader before riff
 * writes into a checkout it only guessed at. `confirm` returning false sends
 * the review to the global store instead.
 */
export async function resolveStorageWithConfirmation(
  source: string,
  confirm: (repoPath: string, ownerRepo: string) => Promise<boolean>
): Promise<string> {
  const resolution = await resolveStorageDir(source)

  if (resolution.needsConfirmation && resolution.repoPath) {
    const parsed = parseSource(source)
    const ownerRepo = parsed ? `${parsed.owner}/${parsed.repo}` : source

    const confirmed = await confirm(resolution.repoPath, ownerRepo)

    if (confirmed) {
      resolvedStorageDirs.set(source, resolution.path)
      return resolution.path
    } else {
      resolvedStorageDirs.set(source, GLOBAL_STORAGE_DIR)
      return GLOBAL_STORAGE_DIR
    }
  }

  resolvedStorageDirs.set(source, resolution.path)
  return resolution.path
}

/**
 * The base storage directory for a source: what startup resolved, or else a
 * resolution without asking, for callers that run before or without it.
 */
export async function getStorageDir(source: string): Promise<string> {
  const cached = resolvedStorageDirs.get(source)
  if (cached) {
    return cached
  }

  const resolution = await resolveStorageDir(source)

  // Nobody was asked, so a guessed checkout is not one riff may write into.
  if (resolution.needsConfirmation) {
    return GLOBAL_STORAGE_DIR
  }

  return resolution.path
}

/**
 * Convert a source identifier to a safe directory name.
 * e.g., "gh:owner/repo#123" -> "gh-owner-repo-123"
 *       "local", "@-", "abc123" -> "local"
 *
 * A pull request is a thing with an identity, so its comments are filed
 * under it. A revset is not: `riff`, `riff @-` and `riff abc123` are the
 * same person's notes on the same worktree, and a comment is anchored to a
 * file and a line rather than to the range it happened to be written under.
 * Filing those separately meant writing a note with `riff @-` and opening
 * `riff` to an empty panel.
 */
export function sourceToDir(source: string): string {
  if (!source.startsWith("gh:")) return LOCAL_DIR
  return source
    .replace(/:/g, "-")
    .replace(/\//g, "-")
    .replace(/#/g, "-")
}
