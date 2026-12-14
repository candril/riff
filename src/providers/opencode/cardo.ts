import type { OpencodeTransport } from "./transport"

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
 * null: riff then simply does not offer @opencode.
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
 * cardo's answer, kept only when the session is really there. Without a
 * transport yet there is nothing to ask, so cardo's word stands.
 */
export async function liveSessionFor(
  prUrl: string,
  transport: Pick<OpencodeTransport, "exists"> | null,
  run: RunCardo = runCardo,
  timeoutMs: number = SESSION_FOR_TIMEOUT_MS
): Promise<CardoSession | null> {
  const session = await sessionFor(prUrl, run, timeoutMs)
  if (!session || !transport) return session
  const live = await transport.exists(session.sessionID).catch(() => false)
  return live ? session : null
}
