/**
 * What riff needs of the opencode session a PR is worked in (spec 121): hand a
 * thread to the lead session, and follow the subagent the lead starts for it.
 *
 * The lead names each subagent after the thread it works on (the skill asks it
 * to put the thread id in the child's title), so a child is tied to its thread
 * by title alone; nothing riff sends to the lead reaches the child otherwise.
 */
export interface OpencodeTransport {
  /** Whether the session is there and not archived; an unreachable server counts as no. */
  exists(sessionId: string): Promise<boolean>
  /** Queue the prompt in the lead session on behalf of one thread. Rejects when the server refuses it. */
  send(threadId: string, prompt: string): Promise<void>
  /** A message for the lead that belongs to no thread, such as "push". */
  sendLead(text: string): Promise<void>
  /**
   * Follow a thread sent before this transport existed (a restart), so a child
   * already running for it is matched again.
   */
  follow(threadId: string): void
  /** Stop the thread's subagent; a thread with none yet turns failed. */
  interrupt(threadId: string): Promise<void>
  on(listener: (event: OpencodeEvent) => void): () => void
  close(): void
}

export type OpencodeEvent =
  | { kind: "queued"; threadId: string }
  // The lead's turn that took the thread ended without a subagent for it:
  // it chose to wait. `text` is the lead's reply to riff's prompt for the
  // thread, "" when it started a subagent, the lead replied to the thread
  // itself, or no reply can be tied to the prompt.
  | { kind: "deferred"; threadId: string; text: string }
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
