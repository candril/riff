import type { FilesTarget } from "../providers/files"
import { statSync } from "node:fs"
import { parsePrLink, type LinkFragment } from "../features/deep-link/parse"

export interface CliArgs {
  target?: string // "123", "#123", "gh:owner/repo#123", URL, revision, or path
  type: "local" | "pr" | "files" // Detected source type

  // For file mode (spec 084)
  filesTarget?: FilesTarget

  // For PR mode
  prNumber?: number
  owner?: string
  repo?: string
  // Where in the PR a URL's fragment points (spec 115)
  link?: LinkFragment

  // A target riff cannot review; nothing else is set
  error?: string

  // Flags
  help?: boolean
  version?: boolean
  demo?: boolean
  render?: boolean
  // Ask which PR to open, even with changes to review (spec 112)
  open?: boolean
  // The opencode session to link for the review on start, as the picker's choice would (`--opencode-session <id>`)
  opencodeSession?: string
}

const SESSION_FLAG = "--opencode-session"

/** `--opencode-session <id>` or `--opencode-session=<id>` taken out of `args`; an error when it names nothing. */
function takeSessionFlag(args: string[]): { rest: string[]; session?: string; error?: string } {
  const rest: string[] = []
  let session: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === SESSION_FLAG) {
      const value = args[i + 1]
      if (!value || value.startsWith("-")) return { rest, error: `${SESSION_FLAG} needs a session id` }
      session = value
      i++
    } else if (arg.startsWith(`${SESSION_FLAG}=`)) {
      session = arg.slice(SESSION_FLAG.length + 1)
      if (!session) return { rest, error: `${SESSION_FLAG} needs a session id` }
    } else {
      rest.push(arg)
    }
  }
  return { rest, session }
}

/**
 * What the filesystem says about a target, so `parseArgs` stays a pure
 * function of its arguments and this answer.
 */
export type PathKind = "file" | "directory" | null

export function probePath(path: string): PathKind {
  try {
    return statSync(path).isDirectory() ? "directory" : "file"
  } catch {
    return null
  }
}

/**
 * Parse CLI arguments to determine mode and target
 */
export function parseArgs(
  args: string[],
  pathKind: (path: string) => PathKind = probePath
): CliArgs {
  const taken = takeSessionFlag(args)
  if (taken.error) return { type: "local", error: taken.error }
  const parsed = parseTarget(taken.rest, pathKind)
  return taken.session && !parsed.error ? { ...parsed, opencodeSession: taken.session } : parsed
}

function parseTarget(args: string[], pathKind: (path: string) => PathKind): CliArgs {
  // Check for flags first
  if (args.includes("-h") || args.includes("--help")) {
    return { type: "local", help: true }
  }
  if (args.includes("-v") || args.includes("--version")) {
    return { type: "local", version: true }
  }
  // The fixture is built and entered before anything else, so the demo ignores
  // whatever else was typed rather than reviewing the launch directory.
  if (args.includes("--demo")) {
    return { type: "local", demo: true }
  }
  if (args.includes("-o") || args.includes("--open")) {
    return { type: "local", open: true }
  }

  // `-r <rev>` is the way out of the ambiguity below: on a repo that holds a
  // directory named `main`, it says which `main` was meant.
  const forced = args.findIndex((arg) => arg === "-r" || arg === "--revision")
  if (forced !== -1) {
    const revision = args[forced + 1]
    return revision ? { target: revision, type: "local" } : { type: "local" }
  }

  // Filter out any remaining flags (for future extensibility)
  const positionalArgs = args.filter((arg) => !arg.startsWith("-"))
  const target = positionalArgs[0]

  if (!target) {
    return { type: "local" }
  }

  // Current branch's PR: "pr"
  if (target === "pr") {
    return { target, type: "pr" }
  }

  // PR number: "#123" or "123"
  const prMatch = target.match(/^#?(\d+)$/)
  if (prMatch) {
    return {
      target,
      type: "pr",
      prNumber: parseInt(prMatch[1]!, 10),
      // owner/repo inferred from current directory
    }
  }

  // Full reference: "gh:owner/repo#123"
  const ghMatch = target.match(/^gh:([^/]+)\/([^#]+)#(\d+)$/)
  if (ghMatch) {
    return {
      target,
      type: "pr",
      owner: ghMatch[1],
      repo: ghMatch[2],
      prNumber: parseInt(ghMatch[3]!, 10),
    }
  }

  // GitHub URL
  const urlMatch = target.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
  if (urlMatch) {
    const link = parsePrLink(target)?.fragment
    return {
      target,
      type: "pr",
      owner: urlMatch[1],
      repo: urlMatch[2],
      prNumber: parseInt(urlMatch[3]!, 10),
      ...(link ? { link } : {}),
    }
  }

  // A path that exists is what was meant (spec 084). `main`, `HEAD` and
  // `src` are all names a directory can also have, and the other precedence
  // loses quietly: `riff src/` would open a diff wherever that resolves.
  // The PR forms above match first, so a bare number stays a PR.
  const kind = pathKind(target)
  if (kind) {
    return {
      target,
      type: "files",
      filesTarget: { path: target, directory: kind === "directory" },
      ...(kind === "file" && args.includes("--render") ? { render: true } : {}),
    }
  }

  // A link that is no PR link (cut off before its number, or an issue) would
  // otherwise go to jj or git as a revision and open the local changes.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target) || /(^|[/.])github\.com\//i.test(target)) {
    return { type: "local", error: `not a GitHub pull request link: ${target}` }
  }

  // Otherwise treat as local revision (branch, commit, jj revset)
  return { target, type: "local" }
}
