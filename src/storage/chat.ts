import { dirname, join } from "path"
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "fs"
import { mkdir } from "fs/promises"
import { hasReviewStore, isPrSource, reviewStoreDir } from "./pr-store"
import { localStorageDir, sourceToDir } from "./resolve"

const CHAT_FILE = "chat.json"
/** Where a review's chat goes once it is an agent thread (spec 121). */
const TAKEN_CHAT_FILE = "chat.migrated.json"

/**
 * Notes are left out: each describes a moment (a failure, a read that did
 * not work), and bringing them back on every launch would pile them up.
 * A question's position is kept only as the label the chat drew, folded
 * into its labels; the excerpt behind it went to the agent and is not
 * sent again.
 */
export type SavedEntry =
  | { kind: "question"; text: string; labels: string[] }
  | { kind: "answer"; text: string; interrupted: boolean }

export interface SavedChat {
  sessionId: string | null
  // The PR head the agent last heard about, so new commits reach it once.
  headSha: string | null
  entries: SavedEntry[]
}

function reviewDir(source: string): string {
  return join(localStorageDir(), sourceToDir(source))
}

/**
 * A review with a store of its own (a PR, or local changes keyed by their
 * bookmark) keeps its conversation there, found from any checkout. Otherwise
 * comments anchor to a file and line, so every local review shares one store;
 * a conversation is about one diff, so each local target keeps its own. The
 * uncommitted changes keep the plain name their file already has. A revset
 * such as `main..@` is no safe file name, hence the hash.
 */
function chatPath(source: string): string {
  if (hasReviewStore(source)) return join(reviewStoreDir(source), CHAT_FILE)
  if (source === "local") return join(reviewDir(source), CHAT_FILE)
  const id = new Bun.CryptoHasher("sha256").update(source).digest("hex").slice(0, 12)
  return join(reviewDir(source), `chat-${id}.json`)
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string")

function toEntry(value: unknown): SavedEntry | null {
  if (typeof value !== "object" || value === null) return null
  const entry = value as Record<string, unknown>
  if (typeof entry.text !== "string") return null
  if (entry.kind === "question" && isStrings(entry.labels)) {
    return { kind: "question", text: entry.text, labels: entry.labels }
  }
  if (entry.kind === "answer" && typeof entry.interrupted === "boolean") {
    return { kind: "answer", text: entry.text, interrupted: entry.interrupted }
  }
  return null
}

/**
 * A PR's chat used to sit in the checkout's store. Moved over the first time
 * it is read; once the new file exists it wins and the old one is left alone.
 */
function adoptLegacyPrChat(source: string): void {
  const path = chatPath(source)
  const legacy = join(reviewDir(source), CHAT_FILE)
  if (legacy === path || existsSync(path) || !existsSync(legacy)) return
  mkdirSync(dirname(path), { recursive: true })
  try {
    renameSync(legacy, path)
  } catch {
    // A checkout on another volume than HOME cannot be renamed across.
    try {
      copyFileSync(legacy, path)
      rmSync(legacy, { force: true })
    } catch {
      // The history stays behind; the review goes on without it.
    }
  }
}

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null)

/**
 * The review's earlier conversation, or null when there is none riff can
 * trust. Never throws: a chat file that cannot be read costs the history,
 * not the review. An entry riff does not recognise is dropped on its own.
 */
export async function loadChat(source: string): Promise<SavedChat | null> {
  try {
    if (isPrSource(source)) adoptLegacyPrChat(source)
    return await readChat(chatPath(source))
  } catch {
    return null
  }
}

async function readChat(path: string): Promise<SavedChat | null> {
  const file = Bun.file(path)
  if (!(await file.exists())) return null
  const data: unknown = await file.json()
  if (typeof data !== "object" || data === null) return null
  const chat = data as Record<string, unknown>
  if (!Array.isArray(chat.entries)) return null
  return {
    sessionId: stringOrNull(chat.sessionId),
    headSha: stringOrNull(chat.headSha),
    entries: chat.entries.map(toEntry).filter((entry): entry is SavedEntry => entry !== null),
  }
}

/**
 * A review's chat, taken out of the way for good: the file is renamed before it
 * is read, so of two riffs on the same PR only one gets it, and no launch
 * after gets it again. The renamed file stays as the record. Null when
 * there is none, or when it cannot be read.
 */
export async function takePrChat(source: string): Promise<{ chat: SavedChat; at: Date } | null> {
  if (!hasReviewStore(source)) return null
  if (isPrSource(source)) adoptLegacyPrChat(source)
  const path = chatPath(source)
  const taken = join(dirname(path), TAKEN_CHAT_FILE)
  try {
    renameSync(path, taken)
  } catch {
    return null
  }
  try {
    const chat = await readChat(taken)
    return chat ? { chat, at: statSync(taken).mtime } : null
  } catch {
    return null
  }
}

/** The last write queued per file, so an answer saved right after its question lands second. */
const writes = new Map<string, Promise<void>>()

function queue(path: string, write: () => Promise<void>): Promise<void> {
  const queued = (writes.get(path) ?? Promise.resolve()).catch(() => {}).then(write)
  writes.set(path, queued)
  void queued.finally(() => {
    if (writes.get(path) === queued) writes.delete(path)
  }).catch(() => {})
  return queued
}

/**
 * The sync write is the final word on the way out: nothing queued before or
 * asked after it may touch the file. Queued work therefore touches the file
 * only in the same synchronous turn as its look at the seal, so the sync
 * write can never land between the two.
 */
const sealed = new Set<string>()

export function saveChat(source: string, chat: SavedChat): Promise<void> {
  const path = chatPath(source)
  // The queue runs one write per file at a time, so one temp name per process is enough.
  const temp = `${path}.${process.pid}.tmp`
  return queue(path, async () => {
    await mkdir(dirname(path), { recursive: true })
    await Bun.write(temp, JSON.stringify(chat, null, 2))
    if (sealed.has(path)) rmSync(temp, { force: true })
    else renameSync(temp, path)
  })
}

export function saveChatSync(source: string, chat: SavedChat): void {
  const path = chatPath(source)
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(chat, null, 2))
  } catch {
    // A conversation that cannot be written is not worth failing the exit over.
  }
  sealed.add(path)
}

export function clearChat(source: string): Promise<void> {
  const path = chatPath(source)
  return queue(path, async () => {
    if (!sealed.has(path)) rmSync(path, { force: true })
  })
}
