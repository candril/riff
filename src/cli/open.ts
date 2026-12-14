/**
 * `riff open <pr-url> [file:line]`: show riff on a PR, or on one line of it,
 * from outside riff (an agent's shell, a script). A riff that already has the
 * PR open is handed the link the way `riff goto` hands it; otherwise a new
 * riff starts in a tmux window to the left of the caller's. Outside tmux there
 * is no place to start one, so the command is printed for the caller to run.
 *
 * `riff open` alone decides from the caller's directory, which may be a jj
 * workspace other than the default: when everything there is pushed and its
 * bookmark (or git branch) has an open PR, it opens that PR as if its link had
 * been given. Otherwise it starts plain `riff` in that directory, its local
 * changes against trunk; no running riff is asked first, since nothing names a
 * local review the way a PR link names its socket. A PR that shows less than
 * the workspace holds would hide work, so anything unpushed means local.
 */

import { parsePrLink } from "../features/deep-link/parse"
import { sendLink, socketPath, type SendOutcome } from "../features/deep-link/socket"
import { diffAnchor } from "../features/permalink/url"

export const OPEN_USAGE = "usage: riff open [<github-pr-url> [file[:line]]]"

export interface OpenDeps {
  send: (path: string, url: string) => Promise<SendOutcome>
  socketFor: (source: string) => string
  insideTmux: () => boolean
  /** Runs tmux with these arguments; resolves to an error message, or null on success. */
  tmux: (args: string[]) => Promise<string | null>
  /** The tmux window id (`@3`) holding the caller's pane, or null when it cannot be told. */
  callerWindow: () => Promise<string | null>
  cwd: () => string
  /** Runs a command (jj, git, gh) in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecResult>
  out: (line: string) => void
  error: (line: string) => void
}

export interface ExecResult {
  code: number
  stdout: string
}

const liveDeps: OpenDeps = {
  send: (path, url) => sendLink(path, url),
  socketFor: (source) => socketPath(source),
  insideTmux: () => Boolean(process.env.TMUX),
  tmux: runTmux,
  callerWindow: tmuxCallerWindow,
  cwd: () => process.cwd(),
  exec: runCommand,
  out: (line) => console.log(line),
  error: (line) => console.error(line),
}

/** `src/a.ts:12` → path and line; a bare path names the file. Null when the line is not a positive number. */
export function parseFileLine(spec: string): { path: string; line?: number } | null {
  const colon = spec.lastIndexOf(":")
  const rawPath = colon === -1 ? spec : spec.slice(0, colon)
  const rawLine = colon === -1 ? undefined : spec.slice(colon + 1)
  const path = rawPath.replace(/^\.\//, "")
  if (path === "") return null
  if (rawLine === undefined) return { path }
  if (!/^\d+$/.test(rawLine)) return null
  const line = Number(rawLine)
  return Number.isSafeInteger(line) && line > 0 ? { path, line } : null
}

/** The `riff` command line a new window runs, or a caller outside tmux is told to run; no url is the local changes. */
export function riffArgv(url?: string): string[] {
  return url ? ["riff", url] : ["riff"]
}

/**
 * `-b` puts the window before its target. Without `-t` the target is the
 * session's active window, which need not be the caller's when it runs from
 * a background pane, so the caller's window is named when it is known.
 */
export function tmuxNewWindowArgs(cwd: string, window: string | null, url?: string): string[] {
  return tmuxWindowLeftArgs(cwd, window, riffArgv(url))
}

/** `argv` in a new tmux window just left of `window`, or of the session's active window when it is not known. */
export function tmuxWindowLeftArgs(cwd: string, window: string | null, argv: string[]): string[] {
  return ["new-window", "-b", ...(window ? ["-t", window] : []), "-c", cwd, ...argv]
}

/** 0 shown (handed over, started in tmux, or printed), 1 bad arguments or tmux failed, 2 the running riff refused the link. */
export async function runOpenCli(args: string[], deps: OpenDeps = liveDeps): Promise<number> {
  if (args.length === 0) {
    const pr = await pushedPrUrl(deps.cwd(), deps.exec)
    return pr ? openPr(pr, undefined, deps) : startWindow(undefined, deps)
  }
  const [url, fileLine] = args
  if (!url || args.length > 2) {
    deps.error(OPEN_USAGE)
    return 1
  }
  return openPr(url, fileLine, deps)
}

async function openPr(url: string, fileLine: string | undefined, deps: OpenDeps): Promise<number> {
  const link = parsePrLink(url)
  if (!link) {
    deps.error(`riff open: not a GitHub pull request link: ${url}`)
    return 1
  }

  let target = url
  if (fileLine !== undefined) {
    const spot = parseFileLine(fileLine)
    if (!spot) {
      deps.error(`riff open: not a file or file:line: ${fileLine}`)
      return 1
    }
    target = `https://github.com/${link.owner}/${link.repo}/pull/${link.number}/files#${diffAnchor(spot.path, spot.line, "RIGHT")}`
  }

  const source = `gh:${link.owner}/${link.repo}#${link.number}`
  const outcome = await deps.send(deps.socketFor(source), target)
  if (outcome.kind === "ok") return 0
  if (outcome.kind === "refused") {
    deps.error(`riff open: ${outcome.message}`)
    return 2
  }

  return startWindow(target, deps)
}

type Exec = OpenDeps["exec"]

const BOOKMARK_LINE = 'commit_id ++ "\\t" ++ local_bookmarks.map(|b| b.name()).join(",") ++ "\\t" ++ remote_bookmarks.map(|b| b.name() ++ "@" ++ b.remote()).join(",") ++ "\\n"'

/**
 * The open PR `riff open` shows for `cwd`, or null when the local changes are
 * the review: not a repo, no bookmark or branch, anything not on origin, or no
 * open PR for it.
 */
export async function pushedPrUrl(cwd: string, exec: Exec): Promise<string | null> {
  if ((await exec(["jj", "root"], cwd)).code === 0) return jjPushedPr(cwd, exec)
  if ((await exec(["git", "rev-parse", "--is-inside-work-tree"], cwd)).code === 0) return gitPushedPr(cwd, exec)
  return null
}

async function jjPushedPr(cwd: string, exec: Exec): Promise<string | null> {
  const nearest = await exec(
    ["jj", "log", "--color=never", "--no-graph", "-r", "heads((trunk()..@) & bookmarks())", "-T", BOOKMARK_LINE],
    cwd
  )
  const lines = nearest.stdout.split("\n").filter(Boolean)
  // Two bookmarked heads mean @ merges two lines of work; no single PR is all of it.
  if (nearest.code !== 0 || lines.length !== 1) return null
  const [commit, locals = "", remotes = ""] = lines[0]!.split("\t")
  const onOrigin = new Set(remotes.split(",").filter(Boolean))
  const bookmark = locals
    .split(",")
    .filter(Boolean)
    .find((name) => onOrigin.has(`${name}@origin`))
  if (!commit || !bookmark) return null

  // Empty changes above the bookmark (a fresh `jj new`) add nothing the PR lacks.
  const above = await exec(
    ["jj", "log", "--color=never", "--no-graph", "-r", `${commit}..@ ~ empty()`, "-T", 'commit_id ++ "\\n"'],
    cwd
  )
  if (above.code !== 0 || above.stdout.trim() !== "") return null

  const remotesList = await exec(["jj", "git", "remote", "list"], cwd)
  const originUrl = remotesList.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([name]) => name === "origin")?.[1]
  return openPrFor(bookmark, originUrl, cwd, exec)
}

async function gitPushedPr(cwd: string, exec: Exec): Promise<string | null> {
  const head = await exec(["git", "symbolic-ref", "--quiet", "--short", "HEAD"], cwd)
  const branch = head.stdout.trim()
  if (head.code !== 0 || !branch) return null

  const upstream = await exec(
    ["git", "for-each-ref", "--format=%(upstream:remotename)\t%(upstream:lstrip=3)", `refs/heads/${branch}`],
    cwd
  )
  const [remote, remoteBranch] = upstream.stdout.trim().split("\t")
  if (upstream.code !== 0 || !remote || !remoteBranch) return null

  const status = await exec(["git", "status", "--porcelain", "--untracked-files=no"], cwd)
  if (status.code !== 0 || status.stdout.trim() !== "") return null
  const ahead = await exec(["git", "rev-list", "--count", "@{upstream}..HEAD"], cwd)
  if (ahead.code !== 0 || ahead.stdout.trim() !== "0") return null

  const remoteUrl = await exec(["git", "remote", "get-url", remote], cwd)
  return openPrFor(remoteBranch, remoteUrl.code === 0 ? remoteUrl.stdout.trim() : undefined, cwd, exec)
}

/**
 * The repo is named from the remote rather than left to gh, which cannot find
 * it from a jj workspace without a git directory of its own.
 */
async function openPrFor(head: string, remoteUrl: string | undefined, cwd: string, exec: Exec): Promise<string | null> {
  const repo = remoteUrl ? githubRepo(remoteUrl) : null
  const result = await exec(
    ["gh", "pr", "list", "--head", head, "--state", "open", "--json", "url", "--limit", "1", ...(repo ? ["--repo", repo] : [])],
    cwd
  )
  if (result.code !== 0) return null
  try {
    const prs = JSON.parse(result.stdout) as Array<{ url?: string }>
    return prs[0]?.url ?? null
  } catch {
    return null
  }
}

/** `git@github.com:o/r.git`, `https://github.com/o/r` → `o/r`; null for any other host. */
export function githubRepo(remoteUrl: string): string | null {
  const match = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/)
  return match ? `${match[1]}/${match[2]}` : null
}

export async function runCommand(argv: string[], cwd: string): Promise<ExecResult> {
  try {
    const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    return { code, stdout }
  } catch {
    return { code: 127, stdout: "" }
  }
}

async function startWindow(target: string | undefined, deps: OpenDeps): Promise<number> {
  if (!deps.insideTmux()) {
    deps.error("riff open: not inside tmux; run:")
    deps.out(riffArgv(target).map(shellQuote).join(" "))
    return 0
  }

  const failure = await deps.tmux(tmuxNewWindowArgs(deps.cwd(), await deps.callerWindow(), target))
  if (failure) {
    deps.error(`riff open: ${failure}`)
    return 1
  }
  return 0
}

export async function runTmux(args: string[]): Promise<string | null> {
  try {
    const proc = Bun.spawn(["tmux", ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
    const exitCode = await proc.exited
    if (exitCode === 0) return null
    const stderr = (await new Response(proc.stderr).text()).trim()
    return stderr || `tmux exited with ${exitCode}`
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export async function tmuxCallerWindow(): Promise<string | null> {
  const pane = process.env.TMUX_PANE
  if (!pane) return null
  try {
    const proc = Bun.spawn(["tmux", "display-message", "-p", "-t", pane, "#{window_id}"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    const [exitCode, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    const window = stdout.trim()
    return exitCode === 0 && window ? window : null
  } catch {
    return null
  }
}

export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`
}
