/**
 * Which line of work a checkout is on: the bookmark on `@` or its nearest
 * ancestor above trunk, or the git branch. `riff open` asks it to find the
 * workspace's PR, and review storage to find the key a PR and its local
 * changes share.
 */

export interface ExecResult {
  code: number
  stdout: string
}

/** Runs a command (jj, git, gh) in `cwd`; never throws. */
export type Exec = (argv: string[], cwd: string) => Promise<ExecResult>

export async function runCommand(argv: string[], cwd: string): Promise<ExecResult> {
  try {
    const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    return { code, stdout }
  } catch {
    return { code: 127, stdout: "" }
  }
}

const BOOKMARK_LINE = 'commit_id ++ "\\t" ++ local_bookmarks.map(|b| b.name()).join(",") ++ "\\t" ++ remote_bookmarks.map(|b| b.name() ++ "@" ++ b.remote()).join(",") ++ "\\n"'

/**
 * Remote bookmarks on origin count as well as local ones: a workspace made
 * at a PR's head as fetched (spec 121's start) has `<branch>@origin` under
 * `@` and no local bookmark unless jj tracks it.
 */
export const NEAREST_BOOKMARK_REVSET = 'heads((trunk()..@) & (bookmarks() | remote_bookmarks(remote=exact:"origin")))'

export interface NearestBookmark {
  commit: string
  /** Local bookmarks on that commit. */
  locals: string[]
  /** `name@remote` for each remote bookmark on it. */
  remotes: string[]
}

/**
 * The bookmarked commit nearest `@` in `trunk()..@`, or null when there is
 * none, or two: then `@` merges two lines of work and no one bookmark names
 * all of it.
 */
export async function nearestBookmark(cwd: string, exec: Exec): Promise<NearestBookmark | null> {
  const nearest = await exec(["jj", "log", "--color=never", "--no-graph", "-r", NEAREST_BOOKMARK_REVSET, "-T", BOOKMARK_LINE], cwd)
  const lines = nearest.stdout.split("\n").filter(Boolean)
  if (nearest.code !== 0 || lines.length !== 1) return null
  const [commit = "", locals = "", remotes = ""] = lines[0]!.split("\t")
  if (!commit) return null
  return { commit, locals: locals.split(",").filter(Boolean), remotes: remotes.split(",").filter(Boolean) }
}

/** The bookmark's name: a local one that is on origin, else any local one, else the one on origin. */
export function bookmarkName(nearest: NearestBookmark): string | null {
  const onOrigin = new Set(nearest.remotes.filter((r) => r.endsWith("@origin")).map((r) => r.slice(0, -"@origin".length)))
  return nearest.locals.find((name) => onOrigin.has(name)) ?? nearest.locals[0] ?? [...onOrigin][0] ?? null
}

/** `git@github.com:o/r.git`, `https://github.com/o/r` → `o/r`; null for any other host. */
export function githubRepo(remoteUrl: string): string | null {
  const match = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}` : null
}

/** origin's url as jj lists it; jj workspaces other than the default have no git directory for git to ask. */
export async function jjOriginUrl(cwd: string, exec: Exec): Promise<string | undefined> {
  const remotesList = await exec(["jj", "git", "remote", "list"], cwd)
  return remotesList.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([name]) => name === "origin")?.[1]
}
