import { randomBytes, randomUUID } from "crypto"
import { mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "fs/promises"
import { join } from "path"
import { outlivedByReply } from "../features/agent-threads/evidence"
import {
  reactionState,
  type AgentMessage,
  type AgentReaction,
  type AgentThreadAnchor,
  type AgentThreadState,
} from "../features/agent-threads/types"
import {
  addAgentReactionIn,
  parseAgentReactions,
  type ThreadAgentReactions,
  applyThreadPatch,
  parseFrontmatterBlock,
  parseReactions,
  serializeReactions,
  toggleReactionIn,
  parseMessage,
  parseThreadMeta,
  serializeFrontmatter,
  serializeMessage,
  type Frontmatter,
  type StoredAgentThread,
  type ThreadPatch,
  type ThreadReactions,
} from "./agent-threads-md"
import { reviewStoreDir } from "./pr-store"
import type { ReactionContent } from "../types"

export type { StoredAgentThread, ThreadPatch } from "./agent-threads-md"

/*
 * Layout, per PR:
 *   agent-threads/<thread-id>/thread.md                       frontmatter only, rewritten whole
 *   agent-threads/<thread-id>/<time>-<author>-<rand>.md       one per message, written once
 *   agent-threads/<thread-id>/reactions.md                    the reviewer's reactions by message file, rewritten whole
 *   agent-threads/<thread-id>/opencode-reactions.md           opencode's 👀 ✅ ❌ the same way (`riff threads react`)
 *
 * A message is never rewritten, so riff, the opencode bridge and a hand edit
 * can each add one without reading the others: no lock, nothing to merge.
 * `thread.md` is rewritten by riff's dispatcher and by `riff threads`, and
 * `reactions.md` by riff's panel, each under `.thread.md.lock` (patchThread,
 * toggleReaction). Reactions sit beside the messages rather than in them,
 * which keeps a message written once.
 */

const THREAD_FILE = "thread.md"
const REACTIONS_FILE = "reactions.md"
const AGENT_REACTIONS_FILE = "opencode-reactions.md"
const NOT_MESSAGES = new Set([THREAD_FILE, REACTIONS_FILE, AGENT_REACTIONS_FILE])

export const agentThreadsDir = (source: string, home?: string) => join(reviewStoreDir(source, home), "agent-threads")
const threadDir = (source: string, id: string, home?: string) => join(agentThreadsDir(source, home), id)

const suffix = () => randomBytes(4).toString("hex")

/**
 * What riff itself last wrote at each path, as `mtimeMs:size`, so the watcher
 * can tell its own writes from another process's. Process-wide: every watcher
 * in this process shares it.
 */
const ownWrites = new Map<string, string>()

export const fileSignature = (stats: { mtimeMs: number; size: number }) => `${stats.mtimeMs}:${stats.size}`

/** True when the file at `path` is exactly as riff last wrote it. */
export const isOwnWrite = (path: string, signature: string) => ownWrites.get(path) === signature

/**
 * Written beside the target and renamed over it, so a reader never sees half a file.
 * The signature is taken from the temp file and recorded before the rename
 * (which keeps mtime and size), so a watcher that scans right after the
 * rename already knows the file is riff's own.
 */
export async function writeAtomic(path: string, content: string): Promise<void> {
  const dir = path.slice(0, path.lastIndexOf("/"))
  const tmp = join(dir, `.${path.slice(dir.length + 1)}.${suffix()}.tmp`)
  await writeFile(tmp, content)
  ownWrites.set(path, fileSignature(await stat(tmp)))
  await rename(tmp, path)
}

/**
 * Compact ISO time, fixed width so names sort by time; the random tail keeps
 * two writers in the same millisecond apart.
 */
export function messageFileName(message: AgentMessage): string {
  const time = new Date(message.at).toISOString().replace(/[-:]/g, "")
  return `${time}-${message.author}-${suffix()}.md`
}

const byTime = (a: { at: string; file: string }, b: { at: string; file: string }) =>
  Date.parse(a.at) - Date.parse(b.at) || a.file.localeCompare(b.file)

async function loadThread(source: string, id: string, home?: string): Promise<StoredAgentThread | null> {
  const dir = threadDir(source, id, home)
  let content: string
  let entries: string[]
  try {
    content = await readFile(join(dir, THREAD_FILE), "utf8")
    entries = await readdir(dir)
  } catch {
    return null
  }
  const meta = parseThreadMeta(id, content)
  if (!meta) return null
  const reactions = entries.includes(REACTIONS_FILE) ? await readReactions(dir) : new Map<string, ReactionContent[]>()
  const agentReactions: ThreadAgentReactions = entries.includes(AGENT_REACTIONS_FILE) ? await readAgentReactions(dir) : new Map()
  const messages = await Promise.all(
    entries
      .filter((file) => !NOT_MESSAGES.has(file) && file.endsWith(".md") && !file.startsWith("."))
      .map(async (file) => {
        const message = await readFile(join(dir, file), "utf8").then(parseMessage, () => null)
        return message ? { ...message, file } : null
      })
  )
  const sorted = messages
    .filter((m): m is AgentMessage & { file: string } => m !== null)
    .sort(byTime)
    .map((message) => {
      const reacted = reactions.get(message.file)
      const acked = agentReactions.get(message.file)
      return { ...message, ...(reacted ? { reactions: reacted } : {}), ...(acked ? { agentReactions: acked } : {}) }
    })
  // Read as done, never rewritten: the event that should have ended it may never come, and no session need be asked.
  if (outlivedByReply({ ...meta, messages: sorted })) {
    const { stateAt: _, ...rest } = meta
    return { ...rest, state: "done", summary: null, messages: sorted }
  }
  return { ...meta, state: stateAfterReactions(meta.state, sorted), messages: sorted }
}

/**
 * opencode's reactions outrank a stored state they came after: the
 * transport writes queued or working on its own clock, and one written
 * after 👀 or ✅ would otherwise keep the thread waiting. A reaction ends
 * queued; ✅ and ❌ end working.
 */
function stateAfterReactions(stored: AgentThreadState, messages: readonly AgentMessage[]): AgentThreadState {
  const said = reactionState(messages)
  if (!said) return stored
  if (stored === "queued") return said
  if (stored === "working" && said !== "working") return said
  return stored
}

const readReactions = (dir: string): Promise<ThreadReactions> =>
  readFile(join(dir, REACTIONS_FILE), "utf8").then(parseReactions, () => new Map())

const readAgentReactions = (dir: string): Promise<ThreadAgentReactions> =>
  readFile(join(dir, AGENT_REACTIONS_FILE), "utf8").then(parseAgentReactions, () => new Map())

/** Every thread of the PR, oldest first. A thread or message that cannot be read is left out, never thrown. */
export async function loadAgentThreads(source: string, home?: string): Promise<StoredAgentThread[]> {
  let ids: string[]
  try {
    ids = (await readdir(agentThreadsDir(source, home), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const threads = await Promise.all(ids.map((id) => loadThread(source, id, home)))
  return threads
    .filter((t): t is StoredAgentThread => t !== null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

export async function loadAgentThread(source: string, id: string, home?: string): Promise<StoredAgentThread | null> {
  return loadThread(source, id, home)
}

export interface NewAgentThread {
  /** Left out or null for a thread on the PR as a whole. */
  anchor?: AgentThreadAnchor | null
  /** The message that starts it, written in the same call. */
  message?: AgentMessage
  id?: string
  createdAt?: string
}

export async function createThread(source: string, input: NewAgentThread, home?: string): Promise<StoredAgentThread> {
  const id = input.id ?? randomUUID()
  const createdAt = input.createdAt ?? input.message?.at ?? new Date().toISOString()
  const anchor = input.anchor ?? null
  const dir = threadDir(source, id, home)
  await mkdir(dir, { recursive: true })
  const meta = applyThreadPatch(new Map(), { anchor, createdAt, resolved: false, state: "idle" })
  await writeAtomic(join(dir, THREAD_FILE), serializeFrontmatter(meta))
  const file = input.message ? await appendMessage(source, id, input.message, home) : null
  return {
    id,
    anchor,
    createdAt,
    resolved: false,
    state: "idle",
    summary: null,
    messages: input.message && file ? [{ ...input.message, file }] : [],
  }
}

/** Adds one message file; returns its name. Safe to call from several processes at once. */
export async function appendMessage(
  source: string,
  threadId: string,
  message: AgentMessage,
  home?: string
): Promise<string> {
  const dir = threadDir(source, threadId, home)
  const name = messageFileName(message)
  await writeAtomic(join(dir, name), serializeMessage(message))
  return name
}

const LOCK_FILE = ".thread.md.lock"
const LOCK_RETRY_MS = 10
const LOCK_WAIT_MS = 5000
/** Longer than any read-modify-write of one small file takes; a lock this old was left by a process that died holding it. */
const LOCK_STALE_MS = 10_000

/**
 * Runs `work` holding the thread's lock: a file only one process can create.
 * riff's dispatcher and `riff threads resolve` both rewrite `thread.md`, and
 * without it the slower of two read-modify-writes would put back what the
 * other changed. The lock is a dotfile without `.md`, so neither the loader
 * nor the watcher sees it.
 */
async function withThreadLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const lock = join(dir, LOCK_FILE)
  const deadline = Date.now() + LOCK_WAIT_MS
  for (;;) {
    const handle = await open(lock, "wx").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
      return null
    })
    if (handle) {
      await handle.close()
      break
    }
    const held = await stat(lock).catch(() => null)
    if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS) await unlink(lock).catch(() => {})
    else if (Date.now() > deadline) throw new Error(`agent thread ${dir}: thread.md stayed locked`)
    else await Bun.sleep(LOCK_RETRY_MS)
  }
  try {
    return await work()
  } finally {
    await unlink(lock).catch(() => {})
  }
}

/**
 * Rewrites `thread.md` with `patch` over it. Fields the patch does not name,
 * known or not, stay as they were. `null` for summary, childId or session id
 * removes it. Safe to call from several processes at once.
 */
export async function patchThread(source: string, threadId: string, patch: ThreadPatch, home?: string): Promise<void> {
  const dir = threadDir(source, threadId, home)
  const path = join(dir, THREAD_FILE)
  await withThreadLock(dir, async () => {
    const parsed = parseFrontmatterBlock(await readFile(path, "utf8"))
    if (!parsed) throw new Error(`agent thread ${threadId}: thread.md is not readable`)
    const meta: Frontmatter = applyThreadPatch(parsed.meta, patch)
    await writeAtomic(path, serializeFrontmatter(meta, parsed.body || undefined))
  })
}

/**
 * Adds the reviewer's `content` to the message stored as `file`, or takes it
 * off where it was there; returns the message's reactions after. Safe to call
 * from several processes at once.
 */
export async function toggleReaction(
  source: string,
  threadId: string,
  file: string,
  content: ReactionContent,
  home?: string
): Promise<ReactionContent[]> {
  const dir = threadDir(source, threadId, home)
  return withThreadLock(dir, async () => {
    const next = toggleReactionIn(await readReactions(dir), file, content)
    await writeAtomic(join(dir, REACTIONS_FILE), serializeReactions(next))
    return next.get(file) ?? []
  })
}

/**
 * Adds opencode's `reaction` to the message stored as `file`; returns the
 * message's reactions of opencode's after. Adding one it already has
 * changes nothing. Safe to call from several processes at once.
 */
export async function addAgentReaction(
  source: string,
  threadId: string,
  file: string,
  reaction: AgentReaction,
  home?: string
): Promise<AgentReaction[]> {
  const dir = threadDir(source, threadId, home)
  return withThreadLock(dir, async () => {
    const next = addAgentReactionIn(await readAgentReactions(dir), file, reaction)
    await writeAtomic(join(dir, AGENT_REACTIONS_FILE), serializeReactions(next))
    return next.get(file) ?? []
  })
}

export async function setThreadState(
  source: string,
  threadId: string,
  state: StoredAgentThread["state"]
): Promise<void> {
  await patchThread(source, threadId, { state })
}

/**
 * The thread files under `home` in place of the user's own, for a reader or
 * writer handed its store rather than reaching for the default one.
 */
export function threadFiles(home?: string) {
  return {
    createThread: (source: string, input: NewAgentThread) => createThread(source, input, home),
    appendMessage: (source: string, threadId: string, message: AgentMessage) => appendMessage(source, threadId, message, home),
    loadAgentThread: (source: string, id: string) => loadAgentThread(source, id, home),
    loadAgentThreads: (source: string) => loadAgentThreads(source, home),
    patchThread: (source: string, threadId: string, patch: ThreadPatch) => patchThread(source, threadId, patch, home),
    toggleReaction: (source: string, threadId: string, file: string, content: ReactionContent) =>
      toggleReaction(source, threadId, file, content, home),
    addAgentReaction: (source: string, threadId: string, file: string, reaction: AgentReaction) =>
      addAgentReaction(source, threadId, file, reaction, home),
  }
}
