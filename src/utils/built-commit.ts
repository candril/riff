/**
 * The commit a build or a dev run is made from, short. In a jj repo that is
 * jj's working-copy commit, since git's HEAD is only `@-` there and names a
 * commit without the change being built; an empty `@` on a single parent
 * builds exactly that parent, so the parent is named, the change a reader
 * would look up. Elsewhere git's HEAD; null when neither answers.
 */
export function builtCommit(cwd?: string): string | null {
  return jjCommit(cwd) ?? gitCommit(cwd)
}

/** Picks the parent for an empty `@` on one parent: same tree, and the one that is not throwaway. */
export const JJ_COMMIT_TEMPLATE =
  'if(empty && parents.len() == 1, parents.map(|p| p.commit_id().short(8)).join(""), commit_id.short(8))'

function jjCommit(cwd?: string): string | null {
  // The snapshot first, so @ holds what is on disk; the read then skips its own.
  if (run(["jj", "util", "snapshot"], cwd) === null) return null
  return run(["jj", "log", "-r", "@", "--no-graph", "--ignore-working-copy", "-T", JJ_COMMIT_TEMPLATE], cwd) || null
}

function gitCommit(cwd?: string): string | null {
  return run(["git", "rev-parse", "--short", "HEAD"], cwd) || null
}

function run(cmd: string[], cwd?: string): string | null {
  try {
    const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "ignore" })
    return result.exitCode === 0 ? result.stdout.toString().trim() : null
  } catch {
    return null
  }
}
