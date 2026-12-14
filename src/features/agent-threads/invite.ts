/**
 * Handing an agent thread to the PR's opencode session (spec 121). The lead
 * session gets the whole thread as a prompt it reads with the riff-threads
 * skill (src/cli/opencode-skill.ts): the thread id it titles the subagent
 * with, where in the PR the thread is, and everything said so far, riff's
 * answers included, since a subagent starts knowing nothing of the review.
 */

import { anchorPlace } from "../../providers/agent/thread-prompt"
import { formatDiffLine, hunksOf } from "../../providers/agent/hunks"
import type { OpencodeTransport } from "../../providers/opencode/transport"
import { appendMessage, patchThread, type StoredAgentThread } from "../../storage/agent-threads"
import type { DiffFile } from "../../utils/diff-parser"
import type { ThreadStore } from "./riff-answer"
import type { AgentMessage, AgentThreadAnchor } from "./types"

const fileStore: ThreadStore = { appendMessage, patchThread }

const WHO: Record<AgentMessage["author"], string> = {
  you: "reviewer",
  riff: "riff's agent",
  opencode: "opencode",
}

/** The hunk the anchor sits in and the lines it covers, or null where the diff no longer shows it. */
function anchoredLines(anchor: AgentThreadAnchor, files: readonly DiffFile[]): { header: string; selected: string[] } | null {
  const file = files.find((f) => f.filename === anchor.filename)
  if (!file) return null
  const side = anchor.side === "LEFT" ? "oldLine" : "newLine"
  const first = Math.min(anchor.startLine ?? anchor.line, anchor.line)
  for (const hunk of hunksOf(file)) {
    const selected = hunk.lines.filter((line) => {
      const at = line[side]
      return at !== undefined && at >= first && at <= anchor.line
    })
    if (selected.some((line) => line[side] === anchor.line)) {
      return { header: hunk.header, selected: selected.map(formatDiffLine) }
    }
  }
  return null
}

function anchorLines(anchor: AgentThreadAnchor | null, files: readonly DiffFile[]): string[] {
  if (!anchor) return ["Anchor: the whole PR, no particular line."]
  const side = anchor.side === "LEFT" ? "old (the base, a removed line)" : "new (the PR's head)"
  const lines = [`Anchor: ${anchorPlace(anchor)}, ${side} side.`]
  const shown = anchoredLines(anchor, files)
  if (!shown) return [...lines, "The diff no longer shows that line; read the file at the PR's head."]
  return [...lines, `Hunk: ${shown.header}`, "Selected lines:", "```diff", ...shown.selected, "```"]
}

/** What the lead session is sent for `thread`, whose last message is the reviewer's request. */
export function opencodePrompt(thread: StoredAgentThread, files: readonly DiffFile[], prUrl: string | null): string {
  const lines = [
    `riff thread ${thread.id}`,
    "",
    `A reviewer invited you from a riff agent thread${prUrl ? ` on ${prUrl}` : ""}. ` +
      `Use the riff-threads skill: hand this to a subagent whose title contains "riff thread ${thread.id}".`,
    "",
    ...anchorLines(thread.anchor, files),
    "",
    "The thread so far:",
  ]
  for (const message of thread.messages) {
    lines.push(`--- ${WHO[message.author]}, ${message.at.slice(0, 16).replace("T", " ")}`, ...message.body.split("\n"))
  }
  lines.push("", "Act on the reviewer's last message. Your subagent's final message is what riff shows in the thread.")
  return lines.join("\n")
}

export interface OpencodeInviterDeps {
  /** The transport to the PR's session, or null while none is linked. */
  transport: () => OpencodeTransport | null
  source: string
  files: () => readonly DiffFile[]
  prUrl: () => string | null
  store?: ThreadStore
  now?: () => Date
  /** The thread's files changed, so its reader loads them again. */
  saved?: (threadId: string) => void
}

export type OpencodeInviter = ReturnType<typeof createOpencodeInviter>

export function createOpencodeInviter(deps: OpencodeInviterDeps) {
  const store = deps.store ?? fileStore
  const now = deps.now ?? (() => new Date())

  async function write(threadId: string, run: () => Promise<unknown>) {
    await run().catch(() => {})
    deps.saved?.(threadId)
  }

  return {
    /**
     * Sends the thread to the lead session and marks it queued before the
     * send, so a `working` that races the answer is not overwritten. False
     * when there is no session to send to: the caller answers otherwise.
     */
    async invite(thread: StoredAgentThread): Promise<boolean> {
      const transport = deps.transport()
      if (!transport) return false
      await write(thread.id, () => store.patchThread(deps.source, thread.id, { state: "queued", summary: null }))
      try {
        await transport.send(thread.id, opencodePrompt(thread, deps.files(), deps.prUrl()))
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        await write(thread.id, async () => {
          await store.patchThread(deps.source, thread.id, { state: "failed" })
          await store.appendMessage(deps.source, thread.id, {
            author: "riff",
            at: now().toISOString(),
            body: `Could not hand this to opencode. ${reason}`,
          })
        })
      }
      return true
    },
  }
}
