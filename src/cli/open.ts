/**
 * `riff open <pr-url> [file:line]`: show riff on a PR, or on one line of it,
 * from outside riff (an agent's shell, a script). A riff that already has the
 * PR open is handed the link the way `riff goto` hands it; otherwise a new
 * riff starts in a tmux window to the left of the caller's. Outside tmux there
 * is no place to start one, so the command is printed for the caller to run.
 *
 * `riff open` alone starts plain `riff` there, in the caller's directory: its
 * local changes against trunk. No running riff is asked first, since nothing
 * names a local review the way a PR link names its socket.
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
  out: (line: string) => void
  error: (line: string) => void
}

const liveDeps: OpenDeps = {
  send: (path, url) => sendLink(path, url),
  socketFor: (source) => socketPath(source),
  insideTmux: () => Boolean(process.env.TMUX),
  tmux: runTmux,
  callerWindow: tmuxCallerWindow,
  cwd: () => process.cwd(),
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
  return ["new-window", "-b", ...(window ? ["-t", window] : []), "-c", cwd, ...riffArgv(url)]
}

/** 0 shown (handed over, started in tmux, or printed), 1 bad arguments or tmux failed, 2 the running riff refused the link. */
export async function runOpenCli(args: string[], deps: OpenDeps = liveDeps): Promise<number> {
  if (args.length === 0) return startWindow(undefined, deps)
  const [url, fileLine] = args
  if (!url || args.length > 2) {
    deps.error(OPEN_USAGE)
    return 1
  }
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

async function runTmux(args: string[]): Promise<string | null> {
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

async function tmuxCallerWindow(): Promise<string | null> {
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

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`
}
