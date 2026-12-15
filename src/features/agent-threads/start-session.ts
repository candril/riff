/**
 * `/opencode` on a PR no session is linked to (spec 121): a jj workspace at
 * the PR's head beside the reader's clone, and an opencode session started
 * in it on the service cardo watches. What links the session, hands it the
 * thread and shows it is agent-dispatch's; this only makes the place and
 * the session.
 */

import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import type { CardoSession } from "../../providers/opencode/cardo"
import { createSession } from "../../providers/opencode/transport-server"
import { findLocalClone } from "../../storage/resolve"

/** The PR as the start needs it. */
export interface PrHead {
  owner: string
  repo: string
  number: number
  url: string
  title: string
  /** The head branch, on origin unless the PR comes from a fork. */
  headRef: string
  /** Set for a fork's PR: the repo its branch lives in. */
  fork: string | null
}

export interface ExecOutcome {
  code: number
  stdout: string
  stderr: string
}

export interface SessionStarterDeps {
  findClone: (owner: string, repo: string) => Promise<string | null>
  /** Runs a command in `cwd`; never throws. */
  exec: (argv: string[], cwd: string) => Promise<ExecOutcome>
  exists: (path: string) => boolean
  createSession: (directory: string, title: string) => Promise<CardoSession>
  /** Where the start is, for the thread's pending row. */
  progress: (step: string) => void
}

export type StartOutcome =
  | { kind: "no-clone" }
  | { kind: "failed"; reason: string }
  | { kind: "started"; session: CardoSession; directory: string; reused: boolean }

/** `<clone>/../agents/<repo>-pr-<N>`, where the reader's other agent workspaces are. */
export function prWorkspaceDir(clone: string, repo: string, number: number): string {
  return join(dirname(clone), "agents", prWorkspaceName(repo, number))
}

export const prWorkspaceName = (repo: string, number: number) => `${repo}-pr-${number}`

/** A string literal in a revset, so a branch with `/` or `-` names the bookmark it is. */
const revsetString = (value: string) => JSON.stringify(value)

/** The head branch on origin, as fetched; `@` of the new workspace sits on top of it. */
export function headRevision(pr: Pick<PrHead, "headRef">): string {
  return `remote_bookmarks(exact:${revsetString(pr.headRef)}, exact:"origin")`
}

/** A failed command as one line: the step, and the last thing it said. */
export function failureReason(step: string, result: ExecOutcome): string {
  const said = (result.stderr || result.stdout).trim().split("\n").filter(Boolean).at(-1)
  return `${step} failed${said ? `: ${said}` : ` (exit ${result.code})`}`
}

export type WorkspaceOutcome =
  | { kind: "no-clone" }
  | { kind: "failed"; reason: string }
  | { kind: "ready"; clone: string; directory: string; reused: boolean }

/**
 * Finds the reader's clone of the PR's repo, fetches there, and finds or
 * adds the jj workspace `name` beside the clone at the PR's head. Session
 * starts and riff's edit workspace (spec 122) both stand on it.
 */
export async function prepareWorkspace(
  pr: Pick<PrHead, "owner" | "repo" | "number" | "headRef" | "fork">,
  name: string,
  deps: Pick<SessionStarterDeps, "findClone" | "exec" | "exists" | "progress">
): Promise<WorkspaceOutcome> {
  deps.progress("finding the clone")
  const found = await deps.findClone(pr.owner, pr.repo)
  if (!found) return { kind: "no-clone" }
  if (pr.fork) return { kind: "failed", reason: `#${pr.number}'s branch is on the fork ${pr.fork}, not on origin` }

  // The clone may itself be one of the agents' workspaces; theirs sit beside the default one.
  const root = await deps.exec(["jj", "workspace", "root", "--name", "default"], found)
  if (root.code !== 0) return { kind: "failed", reason: failureReason("jj workspace root", root) }
  const clone = root.stdout.trim() || found

  deps.progress(`fetching in ${clone}`)
  const fetched = await deps.exec(["jj", "git", "fetch"], clone)
  if (fetched.code !== 0) return { kind: "failed", reason: failureReason("jj git fetch", fetched) }

  const directory = join(dirname(clone), "agents", name)
  const reused = deps.exists(directory)
  if (!reused) {
    deps.progress(`adding workspace ${directory}`)
    const added = await deps.exec(["jj", "workspace", "add", "--name", name, "-r", headRevision(pr), directory], clone)
    if (added.code !== 0) return { kind: "failed", reason: failureReason("jj workspace add", added) }
  }
  return { kind: "ready", clone, directory, reused }
}

/**
 * A workspace already there for the PR is reused as it is, local work and
 * all; a new one starts at the head as fetched. A fork's branch is not on
 * origin, so riff does not start a session for it.
 */
export async function startPrSession(pr: PrHead, deps: SessionStarterDeps): Promise<StartOutcome> {
  const workspace = await prepareWorkspace(pr, prWorkspaceName(pr.repo, pr.number), deps)
  if (workspace.kind !== "ready") return workspace
  const { directory, reused } = workspace

  deps.progress("starting the session")
  try {
    const session = await deps.createSession(directory, `#${pr.number} ${pr.title}`)
    return { kind: "started", session, directory, reused }
  } catch (error) {
    return { kind: "failed", reason: `starting the session failed: ${error instanceof Error ? error.message : String(error)}` }
  }
}

async function exec(argv: string[], cwd: string): Promise<ExecOutcome> {
  try {
    const proc = Bun.spawn(argv, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code, stdout, stderr }
  } catch (error) {
    return { code: 127, stdout: "", stderr: error instanceof Error ? error.message : String(error) }
  }
}

export const liveStarterDeps: Omit<SessionStarterDeps, "progress"> = {
  findClone: findLocalClone,
  exec,
  exists: existsSync,
  createSession: (directory, title) => createSession(directory, title),
}
