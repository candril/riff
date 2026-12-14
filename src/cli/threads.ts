/**
 * `riff threads …`: a PR's agent threads from the command line (spec 121).
 * This is the opencode side: the session @opencode sends threads to reads
 * and answers them here, so everything it writes is authored "opencode".
 *
 *   riff threads list [--json] [--pr <pr>]
 *   riff threads reply <id> <text> [--pr <pr>]
 *   riff threads resolve <id> [--pr <pr>]
 *   riff threads new <file:line|file:start-end|pr> <text> [--pr <pr>]
 *   riff threads install-skill
 *
 * `<pr>` is a GitHub PR link, `owner/repo#N` or `gh:owner/repo#N`; without
 * it, the PR of the checkout's branch. `<id>` is the full id or any prefix
 * only one thread starts with.
 */

import { readFile } from "fs/promises"
import { join } from "path"
import { parsePrLink } from "../features/deep-link/parse"
import type { AgentMessage, AgentThreadAnchor } from "../features/agent-threads/types"
import { appendMessage, createThread, loadAgentThreads, patchThread, type StoredAgentThread } from "../storage/agent-threads"
import { hashLine } from "../utils/line-hash"
import { installOpencodeSkill } from "./opencode-skill"

export const THREADS_USAGE = [
  "usage: riff threads list [--json] [--pr <pr>]",
  "       riff threads reply <id> <text> [--pr <pr>]",
  "       riff threads resolve <id> [--pr <pr>]",
  "       riff threads new <file:line|pr> <text> [--pr <pr>]",
  "       riff threads install-skill",
].join("\n")

export interface ThreadsDeps {
  /** The storage source of the checkout's PR, `gh:owner/repo#N`; throws when the branch has none. */
  currentPr: () => Promise<string>
  install: () => string
  /** The file at `filename`, relative to the repo root, as the checkout has it; null when it cannot be read. */
  readSource: (filename: string) => Promise<string | null>
  now: () => string
  out: (line: string) => void
  error: (line: string) => void
}

const liveDeps: ThreadsDeps = {
  currentPr: async () => {
    const { resolveCurrentPr } = await import("../providers/current-pr")
    const { getCurrentRepo } = await import("../providers/github/exec")
    const [number, { owner, repo }] = await Promise.all([resolveCurrentPr(), getCurrentRepo()])
    return `gh:${owner}/${repo}#${number}`
  },
  install: () => installOpencodeSkill(),
  readSource: async (filename) => {
    const { findRepoRoot } = await import("../storage/resolve")
    const root = (await findRepoRoot()) ?? process.cwd()
    return readFile(join(root, filename), "utf8").catch(() => null)
  },
  now: () => new Date().toISOString(),
  out: (line) => console.log(line),
  error: (line) => console.error(line),
}

const SHORT_ID = 8

/** `gh:owner/repo#N` for a PR link, `owner/repo#N` or `gh:owner/repo#N`; null for anything else. */
export function prSource(spec: string): string | null {
  const link = parsePrLink(spec)
  if (link) return `gh:${link.owner}/${link.repo}#${link.number}`
  const match = spec.trim().match(/^(?:gh:)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/)
  if (!match) return null
  const number = Number(match[3])
  return Number.isSafeInteger(number) && number > 0 ? `gh:${match[1]}/${match[2]}#${number}` : null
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
 * The anchor with the hash the app gives a thread it starts there: the
 * anchored (last) line as the checkout reads it, so the thread can tell when
 * that line moves (spec 083). A message instead when the line is not there.
 */
export async function withAnchorHash(
  anchor: AgentThreadAnchor,
  readSource: ThreadsDeps["readSource"]
): Promise<AgentThreadAnchor | string> {
  const text = await readSource(anchor.filename)
  if (text === null) return `cannot read ${anchor.filename}`
  const lines = text.split("\n")
  if (anchor.line > lines.length) return `${anchor.filename} has ${lines.length} lines, not ${anchor.line}`
  return { ...anchor, anchorHash: hashLine(lines[anchor.line - 1]!) }
}

function lastMessage(thread: StoredAgentThread): AgentMessage | null {
  return thread.messages[thread.messages.length - 1] ?? null
}

function oneLine(body: string, max = 80): string {
  const line = body.trim().split("\n")[0] ?? ""
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export function listLine(thread: StoredAgentThread): string {
  const last = lastMessage(thread)
  const state = thread.resolved ? `${thread.state}, resolved` : thread.state
  const said = last ? `${last.author}: ${oneLine(last.body)}` : "(no messages)"
  return `${thread.id.slice(0, SHORT_ID)}  ${anchorLabel(thread.anchor)}  [${state}]  ${said}`
}

function listJson(thread: StoredAgentThread) {
  return {
    id: thread.id,
    anchor: thread.anchor,
    state: thread.state,
    resolved: thread.resolved,
    summary: thread.summary,
    lastMessage: lastMessage(thread),
  }
}

type Parsed = { verb: string | undefined; words: string[]; json: boolean; pr: string | undefined } | { bad: string }

function parse(argv: string[]): Parsed {
  const words: string[] = []
  let json = false
  let pr: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--json") json = true
    else if (arg === "--pr") {
      pr = argv[++i]
      if (pr === undefined) return { bad: "--pr needs a PR link or owner/repo#N" }
    } else if (arg.startsWith("--pr=")) pr = arg.slice("--pr=".length)
    else words.push(arg)
  }
  return { verb: words[0], words: words.slice(1), json, pr }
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
    deps.out("opencode loads it in new sessions; @opencode in a riff thread sends the thread there.")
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
    case "reply":
      if (!words[0] || !text) return usage("reply needs <id> and <text>")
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
  if (parsed.pr !== undefined) {
    const fromFlag = prSource(parsed.pr)
    if (!fromFlag) return usage(`not a PR link or owner/repo#N: ${parsed.pr}`)
    source = fromFlag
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
    if (json) deps.out(JSON.stringify(threads.map(listJson), null, 2))
    else if (threads.length === 0) deps.out(`No agent threads on ${source}`)
    else for (const thread of threads) deps.out(listLine(thread))
    return 0
  }

  const found = findThread(threads, words[0]!)
  if (typeof found === "string") {
    deps.error(`riff threads ${verb}: ${found} on ${source}`)
    return 1
  }
  if (verb === "reply") {
    await appendMessage(source, found.id, message(text))
    deps.out(`Replied on ${found.id.slice(0, SHORT_ID)}`)
    return 0
  }
  await patchThread(source, found.id, { resolved: true })
  deps.out(`Resolved ${found.id.slice(0, SHORT_ID)}`)
  return 0
}
