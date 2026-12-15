import { mkdir, readFile, writeFile } from "fs/promises"
import { join } from "path"
import type { CardoSession } from "../providers/opencode/cardo"
import { reviewStoreDir } from "./pr-store"

/**
 * The session cardo last named for a PR, kept for showing offline which
 * session it was. It is never a reason to offer /opencode: only a fresh,
 * live answer from cardo is.
 */
export interface OpencodeLink extends CardoSession {
  /** ISO time cardo last named the session. */
  seenAt: string
}

const linkPath = (source: string) => join(reviewStoreDir(source), "opencode.json")

export async function saveOpencodeLink(source: string, session: CardoSession, now = new Date()): Promise<OpencodeLink> {
  const link: OpencodeLink = {
    sessionID: session.sessionID,
    directory: session.directory,
    service: session.service,
    seenAt: now.toISOString(),
  }
  await mkdir(reviewStoreDir(source), { recursive: true })
  await writeFile(linkPath(source), JSON.stringify(link, null, 2))
  return link
}

export async function loadOpencodeLink(source: string): Promise<OpencodeLink | null> {
  let value: unknown
  try {
    value = JSON.parse(await readFile(linkPath(source), "utf8"))
  } catch {
    return null
  }
  if (!value || typeof value !== "object") return null
  const { sessionID, directory, service, seenAt } = value as Record<string, unknown>
  if (
    typeof sessionID !== "string" ||
    typeof directory !== "string" ||
    typeof service !== "string" ||
    typeof seenAt !== "string"
  ) {
    return null
  }
  return { sessionID, directory, service, seenAt }
}
