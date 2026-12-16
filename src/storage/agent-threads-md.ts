import {
  AGENT_REACTION_NAMES,
  type AgentReaction,
  type AgentAuthor,
  type AgentMessage,
  type AgentThread,
  type AgentThreadAnchor,
  type AgentThreadState,
} from "../features/agent-threads/types"
import { REACTION_CONTENT, type ReactionContent } from "../types"
import { formatAnchorContext, parseAnchorContext } from "../utils/anchor-context"

/**
 * A thread as its folder holds it: what the panel shows, plus what only the
 * dispatchers need (when it started, opencode's child session, riff's SDK
 * session).
 */
export interface StoredAgentThread extends AgentThread {
  createdAt: string
  /** When a queued or working state was written, which a reply from opencode after it outranks (evidence.ts). */
  stateAt?: string
  opencodeChildId?: string
  riffSessionId?: string
}

/**
 * Frontmatter as an ordered map, one level of nesting deep. Kept whole on a
 * rewrite so a field a newer riff (or a hand edit) added survives an older
 * riff patching the state.
 */
export type Frontmatter = Map<string, string | Map<string, string>>

const STATES: readonly AgentThreadState[] = ["idle", "queued", "working", "done", "failed"]
const AUTHORS: readonly AgentAuthor[] = ["you", "riff", "opencode"]

/**
 * What riff once stored as failed when the lead's turn ended without a
 * subagent. The lead may only have queued the thread, so it reads as
 * waiting, and a subagent that starts for it later still takes it.
 */
const NO_SUBAGENT_FAILURE = "opencode finished without starting a subagent for this thread"

function encodeValue(value: string): string {
  const plain = value !== "" && value.trim() === value && !/[\n\r]/.test(value) && !value.startsWith('"')
  return plain ? value : JSON.stringify(value)
}

function decodeValue(raw: string): string {
  if (!raw.startsWith('"')) return raw
  try {
    const value = JSON.parse(raw)
    return typeof value === "string" ? value : raw
  } catch {
    return raw
  }
}

function splitEntry(line: string): [string, string] | null {
  const colon = line.indexOf(":")
  if (colon <= 0) return null
  const key = line.slice(0, colon).trim()
  if (!key) return null
  return [key, line.slice(colon + 1).trim()]
}

export function parseFrontmatterBlock(content: string): { meta: Frontmatter; body: string } | null {
  const match = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) return null
  const meta: Frontmatter = new Map()
  let parent: Map<string, string> | null = null
  for (const line of (match[1] ?? "").split("\n")) {
    if (!line.trim()) continue
    const nested = line.startsWith("  ")
    const entry = splitEntry(line)
    if (!entry) return null
    const [key, raw] = entry
    if (nested) {
      if (!parent) return null
      parent.set(key, decodeValue(raw))
    } else if (raw === "") {
      parent = new Map()
      meta.set(key, parent)
    } else {
      parent = null
      meta.set(key, decodeValue(raw))
    }
  }
  return { meta, body: (match[2] ?? "").replace(/^\n/, "").replace(/\n$/, "") }
}

export function serializeFrontmatter(meta: Frontmatter, body?: string): string {
  const lines = ["---"]
  for (const [key, value] of meta) {
    if (typeof value === "string") {
      lines.push(`${key}: ${encodeValue(value)}`)
      continue
    }
    if (value.size === 0) continue
    lines.push(`${key}:`)
    for (const [inner, innerValue] of value) lines.push(`  ${inner}: ${encodeValue(innerValue)}`)
  }
  lines.push("---")
  if (body !== undefined) lines.push("", body)
  return lines.join("\n") + "\n"
}

const str = (meta: Frontmatter, key: string): string | undefined => {
  const value = meta.get(key)
  return typeof value === "string" ? value : undefined
}

const group = (meta: Frontmatter, key: string): Map<string, string> | undefined => {
  const value = meta.get(key)
  return typeof value === "string" ? undefined : value
}

/** The `anchor` group as an anchor; null when there is none (the PR as a whole), undefined when it is there but unreadable. */
function readAnchor(meta: Frontmatter): AgentThreadAnchor | null | undefined {
  if (!meta.has("anchor")) return null
  const anchor = group(meta, "anchor")
  if (!anchor) return undefined
  const filename = anchor.get("filename")
  const line = Number(anchor.get("line"))
  if (!filename || !Number.isInteger(line) || line < 1) return undefined
  const startLine = Number(anchor.get("startLine"))
  const anchorHash = str(meta, "anchorHash")
  const anchorContext = parseAnchorContext(str(meta, "anchorContext"))
  return {
    filename,
    line,
    side: anchor.get("side") === "LEFT" ? "LEFT" : "RIGHT",
    ...(Number.isInteger(startLine) && startLine >= 1 ? { startLine } : {}),
    ...(anchorHash ? { anchorHash } : {}),
    ...(anchorContext ? { anchorContext } : {}),
  }
}

/**
 * The thread's own fields from `thread.md`, without its messages; null when
 * it cannot be read as a thread. No `anchor` group is a thread on the PR as a
 * whole; since that leaves nothing else to prove the file is a thread, it
 * must at least say when it started, which createThread always writes.
 */
export function parseThreadMeta(id: string, content: string): Omit<StoredAgentThread, "messages"> | null {
  const parsed = parseFrontmatterBlock(content)
  if (!parsed) return null
  const { meta } = parsed
  const createdAt = str(meta, "createdAt")
  const threadAnchor = readAnchor(meta)
  if (threadAnchor === undefined) return null
  if (threadAnchor === null && (!createdAt || Number.isNaN(Date.parse(createdAt)))) return null
  const state = str(meta, "state") as AgentThreadState | undefined
  const opencode = group(meta, "opencode")
  const childId = opencode?.get("childId")
  const riffSessionId = str(meta, "riffSessionId")
  const stateAt = str(meta, "stateAt")
  const stored = opencode?.get("summary") ?? null
  // Earlier builds stored a deferred thread's chip text as its summary; the chip says queued on its own.
  const summary = state === "queued" && stored === "by opencode" ? null : stored
  const deferred = state === "failed" && summary !== null && summary.startsWith(NO_SUBAGENT_FAILURE)
  return {
    id,
    anchor: threadAnchor,
    createdAt: createdAt ?? "",
    resolved: str(meta, "resolved") === "true",
    state: deferred ? "queued" : state && STATES.includes(state) ? state : "idle",
    summary: deferred ? null : summary,
    ...(stateAt ? { stateAt } : {}),
    ...(childId ? { opencodeChildId: childId } : {}),
    ...(riffSessionId ? { riffSessionId } : {}),
  }
}

/** `null` removes an optional field; a null anchor makes it a thread on the PR as a whole. */
export interface ThreadPatch {
  anchor?: AgentThreadAnchor | null
  createdAt?: string
  resolved?: boolean
  state?: AgentThreadState
  /** When the state was written; now by default. Kept only beside a queued or working state, the claims a reply can outlive. */
  stateAt?: string
  summary?: string | null
  opencodeChildId?: string | null
  riffSessionId?: string | null
}

/** Writes `patch` over `meta`, in place, leaving every field it does not name as it was. */
export function applyThreadPatch(meta: Frontmatter, patch: ThreadPatch): Frontmatter {
  const setOrDelete = (target: Map<string, unknown>, key: string, value: string | null | undefined) => {
    if (value === undefined) return
    if (value === null || value === "") target.delete(key)
    else target.set(key, value)
  }
  if (patch.anchor === null) {
    meta.delete("anchor")
    meta.delete("anchorHash")
    meta.delete("anchorContext")
  } else if (patch.anchor) {
    const anchor = group(meta, "anchor") ?? new Map<string, string>()
    anchor.set("filename", patch.anchor.filename)
    anchor.set("line", String(patch.anchor.line))
    setOrDelete(anchor, "startLine", patch.anchor.startLine ? String(patch.anchor.startLine) : null)
    anchor.set("side", patch.anchor.side)
    meta.set("anchor", anchor)
    setOrDelete(meta, "anchorHash", patch.anchor.anchorHash ?? null)
    setOrDelete(meta, "anchorContext", patch.anchor.anchorContext ? formatAnchorContext(patch.anchor.anchorContext) : null)
  }
  setOrDelete(meta, "createdAt", patch.createdAt)
  if (patch.resolved !== undefined) meta.set("resolved", String(patch.resolved))
  setOrDelete(meta, "state", patch.state)
  if (patch.state !== undefined) {
    const claim = patch.state === "queued" || patch.state === "working"
    setOrDelete(meta, "stateAt", claim ? (patch.stateAt ?? new Date().toISOString()) : null)
  }
  if (patch.summary !== undefined || patch.opencodeChildId !== undefined) {
    const opencode = group(meta, "opencode") ?? new Map<string, string>()
    setOrDelete(opencode, "childId", patch.opencodeChildId)
    setOrDelete(opencode, "summary", patch.summary)
    meta.set("opencode", opencode)
  }
  setOrDelete(meta, "riffSessionId", patch.riffSessionId)
  return meta
}

export function serializeMessage(message: AgentMessage): string {
  const meta: Frontmatter = new Map<string, string | Map<string, string>>([
    ["author", message.author],
    ["at", message.at],
  ])
  return serializeFrontmatter(meta, message.body)
}

/** The reviewer's reactions, by message file name. */
export type ThreadReactions = Map<string, ReactionContent[]>

/**
 * `reactions.md`: one line per message reacted to, its file name and the
 * reactions after it, space-separated (`<file>.md: +1 heart`). A reaction
 * riff does not know is dropped, never thrown.
 */
export function parseReactions(content: string): ThreadReactions {
  const parsed = parseFrontmatterBlock(content)
  const reactions: ThreadReactions = new Map()
  if (!parsed) return reactions
  for (const [file, value] of parsed.meta) {
    if (typeof value !== "string") continue
    const words = new Set(value.split(/\s+/))
    const known = REACTION_CONTENT.filter((content) => words.has(content))
    if (known.length > 0) reactions.set(file, known)
  }
  return reactions
}

export function serializeReactions(reactions: ReadonlyMap<string, readonly string[]>): string {
  const meta: Frontmatter = new Map()
  for (const [file, contents] of [...reactions].sort(([a], [b]) => a.localeCompare(b))) {
    if (contents.length > 0) meta.set(file, contents.join(" "))
  }
  return serializeFrontmatter(meta)
}

/** `content` added to the message's reactions, or taken off where it was there. */
export function toggleReactionIn(reactions: ThreadReactions, file: string, content: ReactionContent): ThreadReactions {
  const current = reactions.get(file) ?? []
  const next = current.includes(content) ? current.filter((c) => c !== content) : REACTION_CONTENT.filter((c) => c === content || current.includes(c))
  const out = new Map(reactions)
  if (next.length > 0) out.set(file, next)
  else out.delete(file)
  return out
}

/** opencode's reactions, by message file name. */
export type ThreadAgentReactions = Map<string, AgentReaction[]>

/** `opencode-reactions.md`, in reactions.md's format with AGENT_REACTIONS' names (`<file>.md: eyes done`). */
export function parseAgentReactions(content: string): ThreadAgentReactions {
  const parsed = parseFrontmatterBlock(content)
  const reactions: ThreadAgentReactions = new Map()
  if (!parsed) return reactions
  for (const [file, value] of parsed.meta) {
    if (typeof value !== "string") continue
    const words = new Set(value.split(/\s+/))
    const known = AGENT_REACTION_NAMES.filter((name) => words.has(name))
    if (known.length > 0) reactions.set(file, known)
  }
  return reactions
}

/**
 * `reaction` added to the message's; ✅ and ❌ each take the other off, the
 * last word on how it went being the one that holds.
 */
export function addAgentReactionIn(reactions: ThreadAgentReactions, file: string, reaction: AgentReaction): ThreadAgentReactions {
  const outcome: AgentReaction[] = ["done", "failed"]
  const current = (reactions.get(file) ?? []).filter((r) => !(outcome.includes(reaction) && outcome.includes(r)))
  const out = new Map(reactions)
  out.set(file, AGENT_REACTION_NAMES.filter((name) => name === reaction || current.includes(name)))
  return out
}

export function parseMessage(content: string): AgentMessage | null {
  const parsed = parseFrontmatterBlock(content)
  if (!parsed) return null
  const author = str(parsed.meta, "author") as AgentAuthor | undefined
  const at = str(parsed.meta, "at")
  if (!author || !AUTHORS.includes(author) || !at || Number.isNaN(Date.parse(at))) return null
  return { author, at, body: parsed.body }
}
