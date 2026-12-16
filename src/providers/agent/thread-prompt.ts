import { invitesOpencode } from "../../features/agent-threads/route"
import type { AgentMessage, AgentThread, AgentThreadAnchor } from "../../features/agent-threads/types"
import type { DiffFile } from "../../utils/diff-parser"
import { EXCERPT_RADIUS } from "../../features/chat/position-of"
import { hunksOf } from "./hunks"
import type { ExcerptLine, Position } from "./position"

/** `src/a.ts:10-12 (old)`, as a comment's place reads; the PR itself for a thread on no line. */
export function anchorPlace(anchor: AgentThreadAnchor | null): string {
  if (!anchor) return "the PR as a whole"
  const lines = anchor.startLine && anchor.startLine !== anchor.line ? `${anchor.startLine}-${anchor.line}` : String(anchor.line)
  return `${anchor.filename}:${lines}${anchor.side === "LEFT" ? " (old)" : ""}`
}

const lineOn = (line: ExcerptLine, side: "old" | "new") => (side === "old" ? line.oldLine : line.newLine)

/**
 * The anchor as the chat sends a cursor: its hunk around the line, so the
 * agent reads the code the thread is about without a tool call. A line the
 * diff no longer shows (the PR moved on under the thread) keeps its place
 * and goes without an excerpt.
 */
export function anchorPosition(anchor: AgentThreadAnchor | null, files: readonly DiffFile[]): Position | null {
  if (!anchor) return null
  const side = anchor.side === "LEFT" ? "old" : "new"
  const place: Position = {
    path: anchor.filename,
    side,
    line: anchor.line,
    excerpt: [],
    label: anchorPlace(anchor),
    ...(anchor.startLine && anchor.startLine !== anchor.line
      ? { selection: { start: anchor.startLine, end: anchor.line } }
      : {}),
  }
  const file = files.find((f) => f.filename === anchor.filename)
  if (!file) return place
  for (const hunk of hunksOf(file)) {
    const at = hunk.lines.findIndex((line) => lineOn(line, side) === anchor.line)
    if (at < 0) continue
    const from = Math.max(0, at - EXCERPT_RADIUS)
    return {
      ...place,
      hunkHeader: hunk.header,
      excerpt: hunk.lines.slice(from, at + EXCERPT_RADIUS + 1),
      cursorIndex: at - from,
    }
  }
  return place
}

const WHO: Record<AgentMessage["author"], string> = {
  you: "you (the reviewer)",
  riff: "riff (you, riff's agent)",
  opencode: "opencode (the session that wrote the PR)",
}

/** A message has no id; its author, time and text tell it apart, also when the thread is read again from disk. */
export const messageKey = (message: AgentMessage) => `${message.at}\u0000${message.author}\u0000${message.body}`

const stamp = (at: string) => at.slice(0, 16).replace("T", " ")

function messageLines(message: AgentMessage, summary: string | null): string[] {
  const did = summary ? ` - it reports: ${summary}` : ""
  return [`--- ${WHO[message.author]}, ${stamp(message.at)}${did}`, ...message.body.split("\n")]
}

const ROLES =
  "The reviewer writes as \"you\". \"riff\" is you, riff's agent: you read the diff and answer. " +
  "\"opencode\" is the session that wrote the PR: it changes the code when the reviewer invites it, " +
  "and its messages are what it did."

// The thread panel is about fifty columns wide: three full sentences already wrap to five lines,
// so "three lines" has to be spelled out as words, not sentences.
export const THREAD_REPLY =
  "Answer the reviewer's last message in 40 words at most: one or two short sentences, the answer first, " +
  "code as `path:line`. No preamble, no recap, no summary, no lists or headings. " +
  "Go longer only when they explicitly ask for detail. Your answer is your next message in this thread."

// riff's agent only ever gets a /opencode message that no session took (the picker dismissed, no clone,
// the session gone); left unsaid, it tells the reviewer opencode will do it, and nobody does.
const UNDELIVERED =
  "The reviewer's last message was addressed to opencode, but no opencode session received it: none was chosen for this PR. " +
  "Say so in one line, so they can send it again with a session, then help as far as reading the diff allows. You cannot change code or push."

/**
 * What riff's agent is sent for a thread: the whole transcript for a session
 * that has not seen it, or only `messages` (what is new since its last
 * answer) for one that has. opencode's one-line summary of what it touched
 * goes with its last message, the result it summarises.
 */
export function threadPrompt(
  thread: Pick<AgentThread, "id" | "anchor" | "summary" | "messages">,
  messages: readonly AgentMessage[],
  mode: "full" | "new",
): string {
  const lastOpencode = thread.messages.findLast((m) => m.author === "opencode")
  const lines =
    mode === "full"
      ? [`Agent thread ${thread.id}, on ${anchorPlace(thread.anchor)}. ${ROLES}`, "", "The thread so far:"]
      : [`New in agent thread ${thread.id} since your last answer:`]
  for (const message of messages) {
    const isLast = lastOpencode !== undefined && messageKey(message) === messageKey(lastOpencode)
    lines.push(...messageLines(message, isLast ? thread.summary : null))
  }
  lines.push("", THREAD_REPLY)
  const last = messages.at(-1)
  if (last?.author === "you" && invitesOpencode(last.body)) lines.push(UNDELIVERED)
  return lines.join("\n")
}
