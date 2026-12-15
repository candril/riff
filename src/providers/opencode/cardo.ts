/** The opencode session cardo says a PR is worked in. */
export interface CardoSession {
  sessionID: string
  directory: string
  service: string
}

export interface RunResult {
  exitCode: number
  stdout: string
}

/** Runs cardo with the arguments; rejects when it cannot be started. */
export type RunCardo = (args: string[], signal: AbortSignal) => Promise<RunResult>

export const SESSION_FOR_TIMEOUT_MS = 3000

export const runCardo: RunCardo = async (args, signal) => {
  const proc = Bun.spawn(["cardo", ...args], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
  const kill = () => proc.kill()
  signal.addEventListener("abort", kill, { once: true })
  try {
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return { exitCode, stdout }
  } finally {
    signal.removeEventListener("abort", kill)
  }
}

export function parseSessionFor(text: string): CardoSession | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== "object") return null
  const { sessionID, directory, service } = value as Record<string, unknown>
  if (typeof sessionID !== "string" || !sessionID) return null
  if (typeof directory !== "string" || typeof service !== "string") return null
  return { sessionID, directory, service }
}

/**
 * Asks cardo which opencode session works on the PR. Anything short of a
 * clean answer in time (no cardo installed, an error, a hang, garbage) is
 * null: riff then simply does not offer /opencode.
 */
export async function sessionFor(
  prUrl: string,
  run: RunCardo = runCardo,
  timeoutMs: number = SESSION_FOR_TIMEOUT_MS
): Promise<CardoSession | null> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      abort.abort()
      resolve(null)
    }, timeoutMs)
  })
  const asked = run(["session-for", prUrl, "--json"], abort.signal).then(
    (result) => (result.exitCode === 0 ? parseSessionFor(result.stdout) : null),
    () => null
  )
  try {
    return await Promise.race([asked, timedOut])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Why a session is offered for a review: cardo's `created`, `mentioned` and
 * `branch` (a checkout whose bookmark has the PR), `directory` for a local
 * review's checkout, and `cardo` for the one pick of a cardo without `--all`.
 */
export type SessionReason = "created" | "mentioned" | "branch" | "directory" | "cardo"

export interface SessionCandidate extends CardoSession {
  title: string
  /** Epoch ms of its last activity, 0 when unknown. */
  updated: number
  reasons: SessionReason[]
}

export interface SessionCandidates {
  candidates: SessionCandidate[]
  /** Checkouts whose `@` bookmark has the PR, where a new session would start. */
  checkouts: string[]
}

const CARDO_REASONS = new Set<string>(["created", "mentioned", "branch"])

export function parseAllSessionsFor(text: string): SessionCandidates | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (!value || typeof value !== "object" || !Array.isArray((value as { candidates?: unknown }).candidates)) return null
  const raw = value as { candidates: unknown[]; checkouts?: unknown }
  const candidates: SessionCandidate[] = []
  for (const entry of raw.candidates) {
    const session = parseSessionFor(JSON.stringify(entry))
    if (!session) continue
    const { title, updated, reasons } = entry as Record<string, unknown>
    candidates.push({
      ...session,
      title: typeof title === "string" ? title : "",
      updated: typeof updated === "number" ? updated : 0,
      reasons: Array.isArray(reasons) ? (reasons.filter((r) => typeof r === "string" && CARDO_REASONS.has(r)) as SessionReason[]) : [],
    })
  }
  const checkouts = Array.isArray(raw.checkouts) ? raw.checkouts.filter((c): c is string => typeof c === "string") : []
  return { candidates, checkouts }
}

/**
 * Every session cardo weighs for the PR (`session-for --all`). A cardo that
 * predates `--all` refuses the flag; then its one pick is the one candidate.
 * No cardo, an error or a hang is no candidates.
 */
export async function sessionCandidatesFor(
  prUrl: string,
  run: RunCardo = runCardo,
  timeoutMs: number = SESSION_FOR_TIMEOUT_MS
): Promise<SessionCandidates> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      abort.abort()
      resolve("timeout")
    }, timeoutMs)
  })
  const asked = run(["session-for", prUrl, "--json", "--all"], abort.signal).then(
    (result) => (result.exitCode === 0 ? parseAllSessionsFor(result.stdout) : null),
    () => "failed" as const
  )
  try {
    const all = await Promise.race([asked, timedOut])
    if (all && typeof all === "object") return all
    if (all === "timeout" || all === "failed") return { candidates: [], checkouts: [] }
  } finally {
    clearTimeout(timer)
  }
  const one = await sessionFor(prUrl, run, timeoutMs)
  return { candidates: one ? [{ ...one, title: "", updated: 0, reasons: ["cardo"] }] : [], checkouts: [] }
}

