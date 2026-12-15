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
  // it chose to wait. `text` is that turn's final answer, "" when there is
  // none or the lead replied to the thread itself.
  | { kind: "deferred"; threadId: string; text: string }
  | { kind: "working"; threadId: string }
  | { kind: "done"; threadId: string }
  | { kind: "failed"; threadId: string; reason: string }
  | { kind: "result"; threadId: string; text: string; summary: string; offersPush: boolean }
  // Seen as a successful `git push` / `jj git push` in the lead or one of its
  // subagents. opencode has no push event and the shell's output carries no
  // reliable sha, so there is none.
  | { kind: "pushed"; sha?: string }

const ID_CHARS = /[A-Za-z0-9_-]/

/**
 * Whether a child's title names the thread. The id must stand on its own, so
 * thread `t1` is not found in a title naming `t12`.
 */
export function titleNamesThread(title: string, threadId: string): boolean {
  if (!threadId) return false
  let from = 0
  for (;;) {
    const at = title.indexOf(threadId, from)
    if (at < 0) return false
    const before = title[at - 1]
    const after = title[at + threadId.length]
    if ((before === undefined || !ID_CHARS.test(before)) && (after === undefined || !ID_CHARS.test(after))) {
      return true
    }
    from = at + 1
  }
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
