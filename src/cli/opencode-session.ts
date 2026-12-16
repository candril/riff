import type { CardoSession } from "../providers/opencode/cardo"
import { knownServers, sessionInfo } from "../providers/opencode/transport-server"
import { saveOpencodeLink } from "../storage/opencode-link"
import { hasReviewStore } from "../storage/pr-store"

export interface SessionFlagDeps {
  /** Where opencode serves the session and what directory it works in; null when no server says. */
  lookup: (sessionID: string) => Promise<CardoSession | null>
  /** The url riff would try first for a session no server answers for yet. */
  fallbackService: () => string
  save: (source: string, session: CardoSession) => Promise<unknown>
}

const liveDeps: SessionFlagDeps = {
  lookup: (sessionID) => sessionInfo(sessionID),
  fallbackService: () => knownServers()[0]?.url ?? "",
  save: saveOpencodeLink,
}

/**
 * `--opencode-session <id>`: the session stored as the review key's choice
 * before the app loads, exactly as picking it would, so riff links it on
 * start and `/opencode` goes there without asking. A session no server
 * answers for yet (opencode still starting) is stored all the same and
 * connected once one does. Returns why it could not be stored, or null.
 */
export async function linkSessionFromFlag(
  source: string,
  sessionID: string,
  cwd: string,
  deps: SessionFlagDeps = liveDeps
): Promise<string | null> {
  if (!hasReviewStore(source)) return "this review has no store to keep an opencode session in"
  const found = await deps.lookup(sessionID).catch(() => null)
  const session = found ? { sessionID, directory: found.directory, service: found.service } : { sessionID, directory: cwd, service: deps.fallbackService() }
  try {
    await deps.save(source, session)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
