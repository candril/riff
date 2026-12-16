/**
 * A local review follows what an agent does in the repo without waiting for
 * the terminal's focus to come back: every jj operation rewrites
 * `op_heads/heads`, and a git commit, checkout or add rewrites HEAD or the
 * index. A burst of them (an agent's edit, describe, new) settles into one
 * reload, and a reload never runs on top of another.
 */

import { readFileSync, statSync, watch } from "fs"
import { isAbsolute, join, resolve } from "path"
import type { Exec } from "../providers/review-head"

/** A directory to watch, and the entries in it that matter; null takes every one. */
export interface RepoWatchTarget {
  dir: string
  names: readonly string[] | null
}

/**
 * What to watch for the checkout at `cwd`. In a secondary jj workspace
 * `.jj/repo` is a file holding the shared repo's path, relative to `.jj`.
 */
export async function repoWatchTarget(cwd: string, exec: Exec): Promise<RepoWatchTarget | null> {
  const jjRoot = await exec(["jj", "root", "--ignore-working-copy"], cwd)
  if (jjRoot.code === 0 && jjRoot.stdout.trim()) {
    const dotJj = join(jjRoot.stdout.trim(), ".jj")
    const repo = jjRepoDir(dotJj)
    return repo ? { dir: join(repo, "op_heads", "heads"), names: null } : null
  }
  const gitDir = await exec(["git", "rev-parse", "--absolute-git-dir"], cwd)
  if (gitDir.code === 0 && gitDir.stdout.trim()) return { dir: gitDir.stdout.trim(), names: ["HEAD", "index"] }
  return null
}

function jjRepoDir(dotJj: string): string | null {
  const repo = join(dotJj, "repo")
  try {
    if (statSync(repo).isDirectory()) return repo
    const pointer = readFileSync(repo, "utf8").trim()
    return isAbsolute(pointer) ? pointer : resolve(dotJj, pointer)
  } catch {
    return null
  }
}

export interface RepoWatchDeps {
  /** fs.watch by default; calls back with the entry that changed, if the platform says. */
  watch?: (dir: string, onEvent: (name: string | null) => void) => () => void
  schedule?: (run: () => void, ms: number) => () => void
  debounceMs?: number
}

export interface RepoWatch {
  /** Something besides the repo says the diff moved, an agent's result: the same debounced reload. */
  poke(): void
  stop(): void
}

function fsWatch(dir: string, onEvent: (name: string | null) => void): () => void {
  try {
    const watcher = watch(dir, (_event, name) => onEvent(name === null ? null : String(name)))
    watcher.on("error", () => {})
    return () => watcher.close()
  } catch {
    return () => {}
  }
}

function timer(run: () => void, ms: number): () => void {
  const handle = setTimeout(run, ms)
  handle.unref?.()
  return () => clearTimeout(handle)
}

/**
 * Runs `reload` once the repo has been quiet for `debounceMs`. A change while
 * a reload runs queues exactly one more after it: riff's own jj commands
 * snapshot the working copy, which is an operation too, but a second reload
 * finds nothing new to snapshot, so the chain stops there.
 */
export function createRepoWatch(target: RepoWatchTarget | null, reload: () => Promise<void>, deps: RepoWatchDeps = {}): RepoWatch {
  const schedule = deps.schedule ?? timer
  const debounceMs = deps.debounceMs ?? 1000
  let cancel: (() => void) | null = null
  let running = false
  let again = false
  let stopped = false

  const run = async () => {
    cancel = null
    if (stopped) return
    if (running) {
      again = true
      return
    }
    running = true
    try {
      await reload()
    } catch {
      // The reload shows its own failure; the watch goes on.
    } finally {
      running = false
    }
    if (again && !stopped) {
      again = false
      poke()
    }
  }

  const poke = () => {
    if (stopped) return
    cancel?.()
    cancel = schedule(() => void run(), debounceMs)
  }

  const unwatch = target
    ? (deps.watch ?? fsWatch)(target.dir, (name) => {
        if (!target.names || name === null || target.names.includes(name)) poke()
      })
    : () => {}

  return {
    poke,
    stop() {
      stopped = true
      cancel?.()
      cancel = null
      unwatch()
    },
  }
}
