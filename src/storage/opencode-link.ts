import { mkdir, readFile, rm, writeFile } from "fs/promises"
import { join } from "path"
import type { CardoSession } from "../providers/opencode/cardo"
import { reviewStoreDir } from "./pr-store"

/**
 * The opencode session the reader chose for a review key (spec 121), which
 * `/opencode` goes to from then on. A file without `chosenAt` was written
 * by riff linking cardo's pick on its own and is not a choice: it is read
 * as none, so the reader is asked.
 */
export interface OpencodeLink extends CardoSession {
  /** ISO time the reader chose the session. */
  chosenAt: string
}

const linkPath = (source: string) => join(reviewStoreDir(source), "opencode.json")

export async function saveOpencodeLink(source: string, session: CardoSession, now = new Date()): Promise<OpencodeLink> {
  const link: OpencodeLink = {
    sessionID: session.sessionID,
    directory: session.directory,
    service: session.service,
    chosenAt: now.toISOString(),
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
  const { sessionID, directory, service, chosenAt } = value as Record<string, unknown>
  if (
    typeof sessionID !== "string" ||
    typeof directory !== "string" ||
    typeof service !== "string" ||
    typeof chosenAt !== "string"
  ) {
    return null
  }
  return { sessionID, directory, service, chosenAt }
}

/** The choice forgotten, as when its session is gone: the next `/opencode` asks again. */
export async function clearOpencodeLink(source: string): Promise<void> {
  await rm(linkPath(source), { force: true })
}
