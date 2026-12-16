/**
 * What riff needs of the opencode session a PR is worked in (spec 121): hand a
 * thread to the lead session, and follow the lead's turn and the subagent it
 * starts for it (transport-tracker.ts says how a child is tied to a thread).
 */
export interface OpencodeTransport {
  /** Whether the session is there and not archived; an unreachable server counts as no. */
  exists(sessionId: string): Promise<boolean>
  /**
   * What the server says of the session, telling an unreachable server from
   * a gone session; a transport without it is read through `exists`.
   */
  probe?(sessionId: string): Promise<"exists" | "gone" | "unreachable">
  /** Whether the session's server answers now; a transport without it always does. */
  state?(): "reachable" | "unreachable" | "gone"
  /** Queue the prompt in the lead session on behalf of one thread. Rejects when the server refuses it. */
  send(threadId: string, prompt: string): Promise<void>
  /** A message for the lead that belongs to no thread, such as "push". */
  sendLead(text: string): Promise<void>
  /**
   * Follow a thread sent before this transport existed (a restart): its state
   * is read back from the session, and a child running for it is matched again.
   */
  follow(threadId: string, options?: { answered?: boolean; since?: number }): void
  /**
   * Stop the thread: its subagent is interrupted, riff's prompt still in the
   * lead's inbox taken out, and the thread ends failed as stopped.
   */
  interrupt(threadId: string): Promise<void>
  on(listener: (event: OpencodeEvent) => void): () => void
  close(): void
}

export type OpencodeEvent =
  | { kind: "queued"; threadId: string }
  | { kind: "working"; threadId: string }
  | { kind: "done"; threadId: string }
  | { kind: "failed"; threadId: string; reason: string }
  | { kind: "result"; threadId: string; text: string; summary: string; offersPush: boolean }
  // Seen as a successful `git push` / `jj git push` in the lead or one of its
  // subagents. opencode has no push event and the shell's output carries no
  // reliable sha, so there is none.
  | { kind: "pushed"; sha?: string }

const ID_TOKEN = /[A-Za-z0-9_-]+/g

/** The shortest prefix of a thread id a title may name it by: a uuid's first group, as the lead writes it. */
export const SHORT_ID_LENGTH = 8

/**
 * Whether a child's title names the thread: the id, or its first eight or
 * more characters, standing on its own, so thread `t1` is not found in a
 * title naming `t12`. The lead writes `riff 5836ca3b` as often as the whole
 * uuid riff sent it.
 */
export function titleNamesThread(title: string, threadId: string): boolean {
  if (!threadId) return false
  return (title.match(ID_TOKEN) ?? []).some(
    (token) => token === threadId || (token.length >= SHORT_ID_LENGTH && threadId.startsWith(token))
  )
}

export function resultSummary(editedFiles: number, pushed: boolean): string {
  const edits =
    editedFiles === 0 ? "no edits" : editedFiles === 1 ? "edited 1 file" : `edited ${editedFiles} files`
  return pushed ? `${edits}, pushed` : edits
}

/**
 * The skill ends a fix by offering to push. Read off the final text: a run
 * that edited something and mentions pushing, but did not push itself.
 */
export function offersPush(text: string, editedFiles: number, pushed: boolean): boolean {
  return editedFiles > 0 && !pushed && /\bpush/i.test(text)
}

const PUSH_COMMAND = /(?:^|[\s;&|(])(?:jj\s+git\s+push|git\s+push)\b/

export function isPushCommand(command: string): boolean {
  return PUSH_COMMAND.test(command) && !/--dry-run\b/.test(command)
}
