/**
 * What riff's edit workspace needs beyond its tracked files for an editor's
 * language servers to resolve imports: the clone's `node_modules`, linked
 * where the lockfile is the clone's own, and a `dotnet restore` for a .NET
 * repo, run in the background. Both are ignored by the repo, so jj leaves
 * them in place across the `jj new` and `jj abandon @` each `ge` makes.
 */

import { existsSync } from "node:fs"
import { readFile, symlink, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join } from "node:path"
import { failureReason, liveStarterDeps, type ExecOutcome } from "../agent-threads/start-session"

export interface DependencyDeps {
  /** Runs a command in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
  exists: (path: string) => boolean
  /** The file's bytes, or null when it is not there. */
  read: (path: string) => Promise<Uint8Array | null>
  write: (path: string, text: string) => Promise<void>
  symlink: (target: string, path: string) => Promise<void>
  /** Said to the reader as a toast; the restore's progress and anything left undone. */
  notify: (message: string, variant: "info" | "success" | "error") => void
}

export const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "npm-shrinkwrap.json"]

const EXCLUDE_HEADER = "# riff: its edit workspace links node_modules from the clone"

export interface DependencyOutcome {
  /** Repo-relative directories whose `node_modules` was linked. */
  linked: string[]
  /** Why a `node_modules` was not linked, one line each. */
  notes: string[]
  /** The `dotnet restore` started this time, settling when it ends. */
  restore: Promise<void> | null
}

const sameBytes = (a: Uint8Array | null, b: Uint8Array | null) =>
  a !== null && b !== null && a.length === b.length && a.every((byte, i) => byte === b[i])

const dirOf = (path: string) => (dirname(path) === "." ? "" : dirname(path))

/** The directory whose lockfiles govern `dir`: the nearest one up that tracks one, as workspaces share the root's. */
function lockDir(dir: string, tracked: ReadonlySet<string>): string | null {
  for (let at = dir; ; at = dirOf(at)) {
    if (LOCKFILES.some((name) => tracked.has(at ? `${at}/${name}` : name))) return at
    if (at === "") return null
  }
}

/** One readiness per process: a workspace's restore starts once, and a note is said once. */
export function createWorkspaceDependencies() {
  const restoring = new Set<string>()
  const noted = new Set<string>()

  async function linkNodeModules(directory: string, clone: string, tracked: string[], deps: DependencyDeps): Promise<Pick<DependencyOutcome, "linked" | "notes">> {
    const set = new Set(tracked)
    const wanted = tracked
      .filter((path) => path === "package.json" || path.endsWith("/package.json"))
      .map(dirOf)
      .filter((dir) => deps.exists(join(clone, dir, "node_modules")) && !deps.exists(join(directory, dir, "node_modules")))
    const linked: string[] = []
    const notes: string[] = []
    if (wanted.length === 0) return { linked, notes }

    const same: string[] = []
    for (const dir of wanted) {
      const shown = dir || "."
      const locks = lockDir(dir, set)
      if (locks === null) {
        notes.push(`node_modules not linked in ${shown}: no lockfile to compare with the clone's`)
        continue
      }
      const names = LOCKFILES.map((name) => (locks ? `${locks}/${name}` : name)).filter((path) => set.has(path))
      const pairs = await Promise.all(names.map(async (path) => sameBytes(await deps.read(join(directory, path)), await deps.read(join(clone, path)))))
      if (pairs.every(Boolean)) same.push(dir)
      else notes.push(`node_modules not linked in ${shown}: its lockfile differs from the clone's`)
    }
    if (same.length === 0) return { linked, notes }

    // A symlink is not a directory, so `node_modules/` in .gitignore does not
    // cover it and jj would track it; the repo's shared exclude file does.
    const common = await deps.exec(["git", "rev-parse", "--git-common-dir"], directory)
    if (common.code !== 0) {
      notes.push(`node_modules not linked: ${failureReason("git rev-parse --git-common-dir", common)}`)
      return { linked, notes }
    }
    const gitDir = common.stdout.trim()
    const excludePath = join(isAbsolute(gitDir) ? gitDir : join(directory, gitDir), "info", "exclude")
    const existing = new TextDecoder().decode((await deps.read(excludePath)) ?? new Uint8Array())
    const have = new Set(existing.split("\n"))
    const lines = same.map((dir) => `/${dir ? `${dir}/` : ""}node_modules`).filter((line) => !have.has(line))
    if (lines.length > 0) {
      const header = have.has(EXCLUDE_HEADER) ? [] : [EXCLUDE_HEADER]
      const prefix = existing === "" || existing.endsWith("\n") ? existing : `${existing}\n`
      await deps.write(excludePath, `${prefix}${[...header, ...lines].join("\n")}\n`)
    }

    for (const dir of same) {
      try {
        await deps.symlink(join(clone, dir, "node_modules"), join(directory, dir, "node_modules"))
        linked.push(dir)
      } catch (error) {
        notes.push(`node_modules not linked in ${dir || "."}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { linked, notes }
  }

  function startRestore(directory: string, tracked: string[], deps: DependencyDeps): Promise<void> | null {
    const projects = tracked.filter((path) => path.endsWith(".csproj"))
    const solutions = tracked.filter((path) => path.endsWith(".sln") || path.endsWith(".slnx"))
    if (projects.length === 0 && solutions.length === 0) return null
    if (restoring.has(directory)) return null
    if (projects.some((path) => deps.exists(join(directory, dirOf(path), "obj")))) return null
    restoring.add(directory)

    const depth = (path: string) => path.split("/").length
    const solution = [...solutions].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))[0]
    const targets = solution ? [solution] : projects
    const name = directory.split("/").pop() ?? directory
    deps.notify(`Restoring .NET packages in ${name}…`, "info")
    return (async () => {
      for (const target of targets) {
        const result = await deps.exec(["dotnet", "restore", target], directory)
        if (result.code !== 0) {
          deps.notify(failureReason(`dotnet restore ${target}`, result), "error")
          return
        }
      }
      deps.notify(`.NET packages restored in ${name}`, "success")
    })()
  }

  /**
   * Readies `directory`, a workspace of `clone`, for language servers.
   * Never throws: a step that fails is a note, and the editor opens anyway.
   */
  async function ready(directory: string, clone: string, deps: DependencyDeps): Promise<DependencyOutcome> {
    const listed = await deps.exec(["jj", "file", "list", "--ignore-working-copy"], directory)
    if (listed.code !== 0) return { linked: [], notes: [], restore: null }
    const tracked = listed.stdout.split("\n").filter(Boolean)

    const { linked, notes } = await linkNodeModules(directory, clone, tracked, deps).catch((error: unknown) => ({
      linked: [],
      notes: [`node_modules not linked: ${error instanceof Error ? error.message : String(error)}`],
    }))
    for (const note of notes) {
      const key = `${directory}\n${note}`
      if (noted.has(key)) continue
      noted.add(key)
      deps.notify(note, "info")
    }
    return { linked, notes, restore: startRestore(directory, tracked, deps) }
  }

  return { ready }
}

export type WorkspaceDependencies = ReturnType<typeof createWorkspaceDependencies>

const liveDependencies = createWorkspaceDependencies()

/** The app's readiness for `EditWorkspaceDeps.ready`, telling the reader through `notify`. */
export function liveWorkspaceReady(notify: DependencyDeps["notify"]): (directory: string, clone: string) => Promise<DependencyOutcome> {
  const deps: DependencyDeps = {
    exec: liveStarterDeps.exec,
    exists: existsSync,
    read: (path) => readFile(path).then((bytes) => new Uint8Array(bytes), () => null),
    write: (path, text) => writeFile(path, text),
    symlink: (target, path) => symlink(target, path),
    notify,
  }
  return (directory, clone) => liveDependencies.ready(directory, clone, deps)
}
