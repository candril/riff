/**
 * The root of a jj repo's default workspace, the clone riff's own
 * workspaces sit beside. `jj workspace root --name default` answers only
 * where jj recorded the path: a workspace made by an older jj has none, and
 * the command fails with "Workspace has no recorded path: default". Then the
 * checkout that holds the repo store is taken for it: a secondary
 * workspace's `.jj/repo` is a file naming the store, the default one's is the
 * store itself. Read with `--ignore-working-copy`, so a stale clone answers
 * too and riff never snapshots the reader's working copy.
 */

import { readFileSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

export type RootExec = (argv: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr?: string }>

export interface DefaultRootFs {
  /** `.jj/repo`: the store's path when it is a file, "dir" when it is the store, null when missing. */
  readRepoPointer: (jjDir: string) => string | "dir" | null
}

export const liveRootFs: DefaultRootFs = {
  readRepoPointer(jjDir) {
    const path = join(jjDir, "repo")
    try {
      if (statSync(path).isDirectory()) return "dir"
      return readFileSync(path, "utf8").trim()
    } catch {
      return null
    }
  },
}

/** The default workspace's root, or null when `directory` is in no jj repo. */
export async function defaultWorkspaceRoot(directory: string, exec: RootExec, fs: DefaultRootFs = liveRootFs): Promise<string | null> {
  const named = await exec(["jj", "workspace", "root", "--name", "default", "--ignore-working-copy"], directory)
  if (named.code === 0) return named.stdout.trim() || directory

  const own = await exec(["jj", "workspace", "root", "--ignore-working-copy"], directory)
  if (own.code !== 0) return null
  const root = own.stdout.trim() || directory
  const jjDir = join(root, ".jj")
  const pointer = fs.readRepoPointer(jjDir)
  if (pointer === null || pointer === "dir") return root
  // `<main>/.jj/repo`, relative to this workspace's `.jj` when jj wrote it so.
  return dirname(dirname(resolve(jjDir, pointer)))
}

/** The clone riff's workspaces sit beside, or a one-line reason with what to do: a git-only clone gets the command that makes it a jj one. */
export async function jjCloneRoot(found: string, exec: RootExec, fs: DefaultRootFs = liveRootFs): Promise<{ clone: string } | { failed: string }> {
  const clone = await defaultWorkspaceRoot(found, exec, fs)
  if (clone) return { clone }
  return { failed: `${found} is not a jj repo: run \`jj git init --colocate\` there` }
}
