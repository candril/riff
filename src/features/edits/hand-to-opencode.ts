/**
 * An edit that does not apply, handed to the PR's opencode session (spec
 * 122, P3): an agent thread on the edit's stored lines whose first message
 * asks opencode to make it on the current head. Once the thread exists it
 * is the record, so the edit leaves the store.
 */

import { sendAgentMessage, type AgentComposeDeps } from "../agent-threads/compose"
import type { AgentThreadAnchor } from "../agent-threads/types"
import type { StoredAgentThread } from "../../storage/agent-threads"
import { deleteEdit as deleteStoredEdit } from "../../storage/edits"
import { editDiffBlock } from "../../storage/edits-md"
import { hashLine } from "../../utils/line-hash"
import type { AppKeyContext } from "../../app/key-context"
import type { EditsState } from "./state"
import type { Edit } from "./types"

/**
 * The edit's stored lines on the head's side, the last carrying the hash so
 * the thread follows them as any thread does. An insertion replaces no line:
 * the thread sits on the line it goes below (the first, at the top), with
 * no hash, since riff never read that line.
 */
export function editThreadAnchor(edit: Edit): AgentThreadAnchor {
  if (edit.before.length === 0) return { filename: edit.path, line: Math.max(1, edit.endLine), side: "RIGHT" }
  return {
    filename: edit.path,
    line: edit.endLine,
    side: "RIGHT",
    ...(edit.endLine > edit.startLine ? { startLine: edit.startLine } : {}),
    anchorHash: hashLine(edit.before[edit.before.length - 1]!),
  }
}

/** `/opencode`, the edit as a ```diff block, and what to do with it. */
export function handToOpencodeMessage(edit: Edit): string {
  return ["/opencode", "", editDiffBlock(edit), "", "apply this to the current head"].join("\n")
}

export interface HandToOpencodeDeps extends AgentComposeDeps {
  edits: Pick<EditsState, "drop">
  /** The store's delete, bound to the review; tests pass their own. */
  deleteEdit?: (source: string, id: string) => Promise<void>
}

/**
 * Starts the thread and sends its message the way the agent composer does,
 * so the session is the one chosen for the review, or picked now (spec
 * 121). Null, with the edit kept, when no thread was made.
 */
export async function handToOpencode(deps: HandToOpencodeDeps, edit: Edit): Promise<StoredAgentThread | null> {
  const thread = await sendAgentMessage(deps, { kind: "new", anchor: editThreadAnchor(edit) }, handToOpencodeMessage(edit))
  if (!thread) return null
  await (deps.deleteEdit ?? deleteStoredEdit)(deps.source, edit.id)
  deps.edits.drop([edit.id])
  return thread
}

/**
 * What the sync preview's Edits section binds to hand the edit under its
 * cursor to opencode: false where the review has no agent threads, no
 * dispatch or no edits, so the key can say it did nothing.
 */
export function handToOpencodeCommand(
  ctx: Pick<AppKeyContext, "getState" | "agentThreads" | "agentDispatch" | "edits" | "toast" | "render">
): (edit: Edit) => Promise<boolean> {
  return async (edit) => {
    const { agentThreads, agentDispatch, edits } = ctx
    if (!agentThreads || !agentDispatch || !edits) return false
    try {
      const thread = await handToOpencode({ source: ctx.getState().source, agentThreads, dispatch: agentDispatch, edits }, edit)
      if (!thread) return false
      ctx.toast.show(`Handed ${edit.path}:${edit.startLine} to opencode`, "success")
      return true
    } catch (error) {
      ctx.toast.show(`Could not hand the edit to opencode: ${error instanceof Error ? error.message : error}`, "error")
      return false
    } finally {
      ctx.render()
    }
  }
}

/**
 * `o` in the sync preview's Edits section: every pending edit marked ✗
 * (failed, or lost to drift) handed to opencode in turn. The preview closes
 * first, since choosing a session may need the session picker; a hand-off
 * that makes no thread stops the rest.
 */
export async function handFailedEditsToOpencode(
  ctx: Pick<AppKeyContext, "getState" | "agentThreads" | "agentDispatch" | "edits" | "toast" | "render"> & {
    closePreview: () => void
  }
): Promise<void> {
  const failed = (ctx.edits?.list() ?? []).filter(
    (edit) => edit.kind === "pending" && (ctx.edits!.isFailed(edit) || ctx.edits!.isLost(edit))
  )
  if (failed.length === 0) {
    ctx.toast.show("No edit is marked ✗", "info")
    ctx.render()
    return
  }
  ctx.closePreview()
  ctx.render()
  const hand = handToOpencodeCommand(ctx)
  for (const edit of failed) if (!(await hand(edit))) return
}
