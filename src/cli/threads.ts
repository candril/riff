/**
 * `riff threads …`: a PR's agent threads from the command line (spec 121).
 * This is the opencode side: the session /opencode sends threads to reads
 * and answers them here, so everything it writes is authored "opencode".
 *
 *   riff threads list [--json] [--pr <pr>]
 *   riff threads show <id> [--json] [--pr <pr>]
 *   riff threads reply <id> <text> [--pr <pr>]
 *   riff threads react <id> <👀|✅|❌> [--message <n>] [--pr <pr>]
 *   riff threads resolve <id> [--pr <pr>]
 *   riff threads new <file:line|file:start-end|pr> <text> [--pr <pr>]
 *   riff threads install-skill
 *
 * `<pr>` is a GitHub PR link, `owner/repo#N` or `gh:owner/repo#N`, filed
 * under the PR's head branch as riff files it; without it, the review of the
 * checkout's bookmark, which is the same store as its PR's, or else the PR of
 * the checkout's branch. `<id>` is the full id or any prefix only one thread
 * starts with.
 */

import { readFile } from "fs/promises"
import { join } from "path"
import { parsePrLink } from "../features/deep-link/parse"
import {
  AGENT_REACTIONS,
  parseAgentReaction,
  type AgentMessage,
  type AgentReaction,
  type AgentThreadAnchor,
} from "../features/agent-threads/types"
import {
  addAgentReaction,
  appendMessage,
  createThread,
  loadAgentThreads,
  patchThread,
  type StoredAgentThread,
  type ThreadPatch,
} from "../storage/agent-threads"
import { hashLine } from "../utils/line-hash"
import { anchorContextOf } from "../utils/anchor-context"
import { anchorDrift } from "../features/agent-threads/drift"
import { installOpencodeSkill } from "./opencode-skill"
import { REACTION_META } from "../types"
import { setReviewKey } from "../storage/review-key"

export const THREADS_USAGE = [
  "usage: riff threads list [--json] [--pr <pr|owner/repo@bookmark>]",
  "       riff threads show <id> [--json] [--pr <pr>]",
  "       riff threads reply <id> <text> [--pr <pr>]",
  "       riff threads react <id> <👀|✅|❌> [--message <n>] [--pr <pr>]",
  "       riff threads resolve <id> [--pr <pr>]",
  "       riff threads new <file:line|pr> <text> [--pr <pr>]",
  "       riff threads install-skill",
].join("\n")

export interface ThreadsDeps {
  /** The storage source of the checkout's review, its key registered; throws when riff can name none. */
  currentPr: () => Promise<string>
  /** Files a `--pr` source under its head branch, as riff does. */
  keySource: (source: string) => Promise<unknown>
  install: () => string
  /** The file at `filename`, relative to the repo root, as the checkout has it; null when it cannot be read. */
  readSource: (filename: string) => Promise<string | null>
  /** The file as the PR's base has it, which a thread on an old line is looked for in; null when it cannot be read. */
  readBase: (source: string, filename: string) => Promise<string | null>
  now: () => string
  out: (line: string) => void
  error: (line: string) => void
}

/**
 * The checkout's review, its key registered: the review of its bookmark,
 * else its branch's PR. Throws when riff can name neither. `riff edits`
 * reads the same store.
 */
export async function currentReviewSource(): Promise<string> {
  const { keyLocalReview, liveKeyContext } = await import("../storage/review-key-resolve")
  if (await keyLocalReview(LOCAL_SOURCE, liveKeyContext())) return LOCAL_SOURCE
  const { resolveCurrentPr } = await import("../providers/current-pr")
  const { getCurrentRepo } = await import("../providers/github/exec")
  const { hasReviewStore } = await import("../storage/pr-store")
  try {
    const [number, { owner, repo }] = await Promise.all([resolveCurrentPr(), getCurrentRepo()])
    return `gh:${owner}/${repo}#${number}`
  } catch (error) {
    // No key and no PR: the checkout's own store, where riff keeps its threads then.
    if (hasReviewStore(LOCAL_SOURCE)) return LOCAL_SOURCE
    throw error
  }
}

/** Files a `--pr` source under its head branch, as riff does. */
export async function keyPrReviewSource(source: string): Promise<unknown> {
  const { keyPrSource, liveKeyContext } = await import("../storage/review-key-resolve")
  return keyPrSource(source, liveKeyContext())
}

const liveDeps: ThreadsDeps = {
  currentPr: currentReviewSource,
  keySource: keyPrReviewSource,
  install: () => installOpencodeSkill(),
  readSource: async (filename) => {
    const { findRepoRoot } = await import("../storage/resolve")
    const root = (await findRepoRoot()) ?? process.cwd()
    return readFile(join(root, filename), "utf8").catch(() => null)
  },
  readBase: async (source, filename) => {
    const match = source.match(/^gh:([^/]+)\/([^#]+)#(\d+)$/)
    if (!match) return null
    const { getPrBaseFileContent } = await import("../providers/github/content")
    const read = await getPrBaseFileContent(match[1]!, match[2]!, Number(match[3]), filename)
    return read.ok ? read.content : null
  },
  now: () => new Date().toISOString(),
  out: (line) => console.log(line),
  error: (line) => console.error(line),
}

const SHORT_ID = 8
const LOCAL_SOURCE = "local"

/** `gh:owner/repo#N` for a PR link, `owner/repo#N` or `gh:owner/repo#N`; null for anything else. */
export function prSource(spec: string): string | null {
  const link = parsePrLink(spec)
  if (link) return `gh:${link.owner}/${link.repo}#${link.number}`
  const match = spec.trim().match(/^(?:gh:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/)
  if (!match) return null
  const number = Number(match[3])
  return Number.isSafeInteger(number) && number > 0 ? `gh:${match[1]}/${match[2]}#${number}` : null
}

/**
 * `owner/repo@bookmark`, the name riff's prompt gives local changes, as a
 * source keyed by that bookmark; null for anything else.
 */
export function bookmarkSource(spec: string): string | null {
  const match = spec.trim().match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)@(\S+)$/)
  if (!match) return null
  const source = `review:${match[1]}/${match[2]}@${match[3]}`
  setReviewKey(source, { owner: match[1]!, repo: match[2]!, name: match[3]! })
  return source
}

/** `pr` → null (the PR as a whole); `src/a.ts:12` or `src/a.ts:10-12` → its anchor on the new side; undefined when unreadable. */
export function parseAnchor(spec: string): AgentThreadAnchor | null | undefined {
  if (spec === "pr") return null
  const match = spec.match(/^(.+):(\d+)(?:-(\d+))?$/)
  if (!match) return undefined
  const filename = match[1]!.replace(/^\.\//, "")
  const first = Number(match[2])
  const last = match[3] === undefined ? first : Number(match[3])
  if (!filename || first < 1 || last < first) return undefined
  return { filename, line: last, side: "RIGHT", ...(last > first ? { startLine: first } : {}) }
}

export function anchorLabel(anchor: AgentThreadAnchor | null): string {
  if (!anchor) return "pr"
  const lines = anchor.startLine ? `${anchor.startLine}-${anchor.line}` : String(anchor.line)
  return `${anchor.filename}:${lines}${anchor.side === "LEFT" ? " (old)" : ""}`
}

/**
 * The anchor with the hash and context the app gives a thread it starts
 * there: the anchored (last) line and the lines around it as the checkout
 * reads them, so the thread can tell when that line moves or changes (spec
 * 083). A message instead when the line is not there.
 */
export async function withAnchorHash(
  anchor: AgentThreadAnchor,
  readSource: ThreadsDeps["readSource"]
): Promise<AgentThreadAnchor | string> {
  const text = await readSource(anchor.filename)
  if (text === null) return `cannot read ${anchor.filename}`
  const lines = text.split("\n")
  if (anchor.line > lines.length) return `${anchor.filename} has ${lines.length} lines, not ${anchor.line}`
  return {
    ...anchor,
    anchorHash: hashLine(lines[anchor.line - 1]!),
    anchorContext: anchorContextOf(lines, anchor.startLine ?? anchor.line, anchor.line),
  }
}

function lastMessage(thread: StoredAgentThread): AgentMessage | null {
  return thread.messages[thread.messages.length - 1] ?? null
}

function oneLine(body: string, max = 80): string {
  const line = body.trim().split("\n")[0] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The reviewer's reactions as their emoji, then opencode's, after two spaces; empty without any. */
function reactionsOf(message: AgentMessage): string {
  const emoji = [
    ...(message.reactions ?? []).map((content) => REACTION_META[content].emoji),
    ...(message.agentReactions ?? []).map((reaction) => AGENT_REACTIONS[reaction]),
  ]
  return emoji.length ? `  ${emoji.join(" ")}` : ""
}

export function listLine(thread: StoredAgentThread): string {
  const last = lastMessage(thread)
  const state = thread.resolved ? `${thread.state}, resolved` : thread.state
  const said = last ? `${last.author}: ${oneLine(last.body)}${reactionsOf(last)}` : "(no messages)"
  return `${thread.id.slice(0, SHORT_ID)}  ${anchorLabel(thread.anchor)}  [${state}]  ${said}`
}

/** The thread's line as list says it, then every message whole, each with the reviewer's reactions under it. */
export function showText(thread: StoredAgentThread): string {
  const messages = thread.messages.map((message) => {
    const reactions = reactionsOf(message).trim()
    return [`${message.author} · ${message.at}`, message.body, ...(reactions ? [`reactions: ${reactions}`] : [])].join("\n")
  })
  return [listLine(thread), ...messages].join("\n\n")
}

/** A message as `--json` gives it: its file is the store's business. */
function messageJson(message: AgentMessage | null) {
  if (!message) return null
  const { file: _, ...shown } = message
  return shown
}

/**
 * Where a thread's line is now, as `riff comments` says it of a note's:
 * `here`, `moved` to `line` (and `startLine`), `changed` to the lines that
 * replaced it, or `lost`. Null when there is nothing to compare against: a
 * thread on the PR, an anchor written without a hash, or a file that cannot
 * be read.
 */
export type ThreadDrift = { state: "here" | "moved" | "changed"; line: number; startLine?: number } | { state: "lost"; line: null } | null

export function threadDrift(anchor: AgentThreadAnchor | null, text: string | null | undefined): ThreadDrift {
  if (!anchor?.anchorHash || text === undefined) return null
  // A file that cannot be read may be the read failing; anchorDrift calls a missing file lost, which is not known here.
  if (text === null) return null
  const drift = anchorDrift(anchor, text.split("\n"))
  switch (drift.kind) {
    case "unchecked":
      return null
    case "lost":
      return { state: "lost", line: null }
    case "here":
      return { state: "here", line: anchor.line, ...(anchor.startLine !== undefined ? { startLine: anchor.startLine } : {}) }
    case "moved":
    case "changed":
      return { state: drift.kind, line: drift.line, ...(drift.startLine !== undefined ? { startLine: drift.startLine } : {}) }
  }
}

/** Each anchored file read once per side: the checkout for a thread on the new side, the PR's base for one on the old. */
async function driftsOf(threads: readonly StoredAgentThread[], source: string, deps: ThreadsDeps): Promise<Map<string, ThreadDrift>> {
  const reads = new Map<string, Promise<string | null>>()
  const read = (anchor: AgentThreadAnchor) => {
    const key = `${anchor.side}:${anchor.filename}`
    if (!reads.has(key)) reads.set(key, anchor.side === "LEFT" ? deps.readBase(source, anchor.filename) : deps.readSource(anchor.filename))
    return reads.get(key)!
  }
  const entries = await Promise.all(
    threads.map(async (thread): Promise<[string, ThreadDrift]> => [
      thread.id,
      thread.anchor?.anchorHash ? threadDrift(thread.anchor, await read(thread.anchor)) : null,
    ])
  )
  return new Map(entries)
}

function listJson(thread: StoredAgentThread, drift?: ThreadDrift) {
  return {
    id: thread.id,
    anchor: thread.anchor,
    ...(drift !== undefined ? { drift } : {}),
    state: thread.state,
    resolved: thread.resolved,
    summary: thread.summary,
    lastMessage: messageJson(lastMessage(thread)),
  }
}

type Parsed =
  | { verb: string | undefined; words: string[]; json: boolean; pr: string | undefined; message: string | undefined }
  | { bad: string }

function parse(argv: string[]): Parsed {
  const words: string[] = []
  let json = false
  let pr: string | undefined
  let message: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--json") json = true
    else if (arg === "--pr") {
      pr = argv[++i]
      if (pr === undefined) return { bad: "--pr needs a PR link or owner/repo#N" }
    } else if (arg.startsWith("--pr=")) pr = arg.slice("--pr=".length)
    else if (arg === "--message") {
      message = argv[++i]
      if (message === undefined) return { bad: "--message needs the message's number, 0 the first" }
    } else if (arg.startsWith("--message=")) message = arg.slice("--message=".length)
    else words.push(arg)
  }
  return { verb: words[0], words: words.slice(1), json, pr, message }
}

/**
 * The message `react` puts its reaction on: the `--message` one, numbered
 * from 0 as `show` lists them, else the last of the reviewer's, which is
 * what opencode was asked. A message for the caller when there is none.
 */
function reactedMessage(thread: StoredAgentThread, at: string | undefined): AgentMessage | string {
  if (at === undefined) return thread.messages.findLast((m) => m.author === "you") ?? "the thread has no message of yours"
  const index = Number(at)
  const message = Number.isInteger(index) && index >= 0 ? thread.messages[index] : undefined
  return message ?? `no message ${at}: the thread has ${thread.messages.length}, 0 the first`
}

/** The state opencode's reaction puts the thread in; ❌ takes any old reason with it. */
const REACTED_STATE: Record<AgentReaction, ThreadPatch> = {
  eyes: { state: "working" },
  done: { state: "done" },
  failed: { state: "failed", summary: null },
}

/** The thread whose id is, or starts with, `id`; a message for the caller when none or several do. */
function findThread(threads: StoredAgentThread[], id: string): StoredAgentThread | string {
  const exact = threads.find((t) => t.id === id)
  if (exact) return exact
  const matches = threads.filter((t) => t.id.startsWith(id))
  if (matches.length === 1) return matches[0]!
  if (matches.length === 0) return `no thread ${id}`
  return `${id} names ${matches.length} threads: ${matches.map((t) => t.id.slice(0, SHORT_ID)).join(", ")}`
}

/** 0 done, 1 the PR or the thread could not be found, 2 bad arguments. */
export async function runThreadsCli(argv: string[], overrides: Partial<ThreadsDeps> = {}): Promise<number> {
  const deps = { ...liveDeps, ...overrides }
  const parsed = parse(argv)
  if ("bad" in parsed) {
    deps.error(`riff threads: ${parsed.bad}`)
    return 2
  }
  const { verb, words, json } = parsed

  if (verb === "install-skill") {
    const path = deps.install()
    deps.out(`Installed ${path}`)
    deps.out("opencode loads it in new sessions; /opencode in a riff thread sends the thread there.")
    return 0
  }

  const usage = (why: string) => {
    deps.error(`riff threads: ${why}`)
    deps.error(THREADS_USAGE)
    return 2
  }
  const text = words.slice(1).join(" ").trim()
  switch (verb) {
    case "list":
      if (words.length > 0) return usage(`list takes no arguments: ${words.join(" ")}`)
      break
    case "show":
      if (!words[0] || words.length > 1) return usage("show needs exactly one <id>")
      break
    case "reply":
      if (!words[0] || !text) return usage("reply needs <id> and <text>")
      break
    case "react":
      if (!words[0] || words.length !== 2) return usage("react needs <id> and one of 👀 ✅ ❌")
      if (!parseAgentReaction(words[1]!)) return usage(`react takes 👀 (eyes), ✅ (done) or ❌ (failed), not ${words[1]}`)
      break
    case "resolve":
      if (!words[0] || words.length > 1) return usage("resolve needs exactly one <id>")
      break
    case "new":
      if (!words[0] || !text) return usage("new needs <file:line|pr> and <text>")
      break
    default:
      return usage(verb ? `unknown command ${verb}` : "missing command")
  }

  let source: string
  const keyed = parsed.pr !== undefined ? bookmarkSource(parsed.pr) : null
  if (keyed) source = keyed
  else if (parsed.pr !== undefined) {
    const fromFlag = prSource(parsed.pr)
    if (!fromFlag) return usage(`not a PR link, owner/repo#N or owner/repo@bookmark: ${parsed.pr}`)
    source = fromFlag
    await deps.keySource(source).catch(() => {})
  } else {
    try {
      source = await deps.currentPr()
    } catch (error) {
      deps.error(`riff threads: ${error instanceof Error ? error.message : error}; pass --pr <pr>`)
      return 1
    }
  }

  const message = (body: string): AgentMessage => ({ author: "opencode", at: deps.now(), body })

  if (verb === "new") {
    const parsedAnchor = parseAnchor(words[0]!)
    if (parsedAnchor === undefined) return usage(`not file:line, file:start-end or pr: ${words[0]}`)
    const anchor = parsedAnchor && (await withAnchorHash(parsedAnchor, deps.readSource))
    if (typeof anchor === "string") {
      deps.error(`riff threads new: ${anchor}`)
      return 2
    }
    const thread = await createThread(source, { anchor, message: message(text) })
    deps.out(json ? JSON.stringify(listJson(thread), null, 2) : thread.id)
    return 0
  }

  const threads = await loadAgentThreads(source)
  if (verb === "list") {
    if (json) {
      const drifts = await driftsOf(threads, source, deps)
      deps.out(JSON.stringify(threads.map((thread) => listJson(thread, drifts.get(thread.id) ?? null)), null, 2))
    }
    else if (threads.length === 0) deps.out(`No agent threads on ${source}`)
    else for (const thread of threads) deps.out(listLine(thread))
    return 0
  }

  const found = findThread(threads, words[0]!)
  if (typeof found === "string") {
    deps.error(`riff threads ${verb}: ${found} on ${source}`)
    return 1
  }
  if (verb === "show") {
    if (json) deps.out(JSON.stringify({ ...listJson(found), messages: found.messages.map(messageJson) }, null, 2))
    else deps.out(showText(found))
    return 0
  }
  if (verb === "reply") {
    await appendMessage(source, found.id, message(text))
    // opencode answering in the thread ends whatever riff showed it waiting on.
    if (found.state === "queued" || found.state === "working") await patchThread(source, found.id, { state: "done", summary: null })
    deps.out(`Replied on ${found.id.slice(0, SHORT_ID)}`)
    return 0
  }
  if (verb === "react") {
    const reaction = parseAgentReaction(words[1]!)!
    const target = reactedMessage(found, parsed.message)
    if (typeof target === "string" || !target.file) {
      deps.error(`riff threads react: ${typeof target === "string" ? target : "that message is not stored"}`)
      return typeof target === "string" && parsed.message !== undefined ? 2 : 1
    }
    await addAgentReaction(source, found.id, target.file, reaction)
    await patchThread(source, found.id, REACTED_STATE[reaction])
    deps.out(`Reacted ${AGENT_REACTIONS[reaction]} on ${found.id.slice(0, SHORT_ID)}`)
    return 0
  }
  await patchThread(source, found.id, { resolved: true })
  deps.out(`Resolved ${found.id.slice(0, SHORT_ID)}`)
  return 0
}
