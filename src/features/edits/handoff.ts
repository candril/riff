/**
 * Edits handed to opencode (spec 122, Handed to opencode): instead of riff
 * applying the pending edits blindly, the review's opencode session is
 * handed all of them in one agent thread as a hint of what the reviewer
 * wants. It makes that work, or asks in the thread when it is unsure. In
 * local mode the hand edits are already in the working copy.
 *
 * The edits stay in the store, marked with the thread, until it ends: ✅ on
 * a PR drops them once a newer head loads, whatever lines it carries, since
 * the edits were never the patch; ✅ locally marks the hand edits done; ❌
 * or a stop hands them back as plain edits. A reply without either is a
 * question, and the edits wait with opencode for the reviewer's answer.
 */

import { sendAgentMessage, type AgentComposeDeps } from "../agent-threads/compose"
import { reactionState, type AgentThread, type AgentThreadAnchor } from "../agent-threads/types"
import type { StoredAgentThread } from "../../storage/agent-threads"
import { writeEdit as writeStoredEdit, deleteEdit as deleteStoredEdit } from "../../storage/edits"
import { editDiffBlock } from "../../storage/edits-md"
import { hashLine } from "../../utils/line-hash"
import type { AppKeyContext } from "../../app/key-context"
import type { ToastState } from "../toast/state"
import { editThreadAnchor } from "./hand-to-opencode"
import { HANDOFF_HINT } from "./handoff-line"
import { ownPendingEdits, unverifiedHandEdits, type EditsState } from "./state"
import type { Edit } from "./types"

export type HandoffMode = "pr" | "local"

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** One line, then the edits as ```diff blocks: the skill says the rest once, not every message. */
export function handoffMessage(edits: readonly Edit[], mode: HandoffMode): string {
  const line = `/oc ${HANDOFF_HINT}; ask here if unclear, ${mode === "pr" ? "push when green" : "don't commit"}.`
  return [line, "", edits.map(editDiffBlock).join("\n\n")].join("\n")
}

/** The lines a hand edit wrote, the last carrying the hash, as a thread on them would be anchored. */
function handEditAnchor(edit: Edit): AgentThreadAnchor {
  if (edit.after.length === 0) return { filename: edit.path, line: Math.max(1, edit.startLine - 1), side: "RIGHT" }
  const end = edit.startLine + edit.after.length - 1
  return {
    filename: edit.path,
    line: end,
    side: "RIGHT",
    ...(end > edit.startLine ? { startLine: edit.startLine } : {}),
    anchorHash: hashLine(edit.after[edit.after.length - 1]!),
  }
}

/** One edit: the thread sits on its lines. Several: on the review as a whole, which no one of them would stand for. */
export function handoffAnchor(edits: readonly Edit[]): AgentThreadAnchor | null {
  if (edits.length !== 1) return null
  const edit = edits[0]!
  return edit.kind === "hand" ? handEditAnchor(edit) : editThreadAnchor(edit)
}

export interface HandoffDeps extends AgentComposeDeps {
  edits: Pick<EditsState, "upsert">
  /** The store's write, bound to the review; tests pass their own. */
  writeEdit?: (source: string, edit: Edit) => Promise<void>
}

/**
 * Starts the thread the way the agent composer does, so the session is the
 * review's, or picked now (spec 121), then marks each edit with it. Null,
 * every edit left as it was, when no thread was made.
 */
export async function handToOpencode(deps: HandoffDeps, edits: readonly Edit[], mode: HandoffMode): Promise<StoredAgentThread | null> {
  if (edits.length === 0) return null
  const thread = await sendAgentMessage(deps, { kind: "new", anchor: handoffAnchor(edits) }, handoffMessage(edits, mode))
  if (!thread) return null
  const marked = edits.map((edit): Edit => ({ ...edit, opencode: { thread: thread.id } }))
  const write = deps.writeEdit ?? writeStoredEdit
  for (const edit of marked) await write(deps.source, edit)
  deps.edits.upsert(marked)
  return thread
}

export type HandoffOutcome = "running" | "asking" | "done" | "failed"

/**
 * What the thread says of the edits: opencode's ❌, a failed or stopped
 * thread, or riff's agent answering in its place (the session picker was
 * dismissed) hand them back; ✅ is done; opencode's reply without either is
 * a question for the reviewer; anything else is still running.
 */
export function handoffOutcome(thread: Pick<AgentThread, "messages" | "state">): HandoffOutcome {
  const reacted = reactionState(thread.messages)
  if (reacted === "failed" || thread.state === "failed") return "failed"
  if (reacted === "done") return "done"
  const last = thread.messages.at(-1)?.author
  if (last === "riff") return "failed"
  return last === "opencode" ? "asking" : "running"
}

export interface HandoffPlan {
  /** Pending edits whose thread ended ✅ with a newer head loaded: they leave the store. */
  done: Edit[]
  /** Edits whose thread failed or was stopped: plain edits again. */
  back: Edit[]
  /** Hand edits whose thread ended ✅: kept, marked done. */
  verified: Edit[]
}

/**
 * What to do with each edit marked with a thread, from the threads as
 * loaded. An edit whose thread is not among them is left: the threads may
 * not have loaded yet.
 */
export function handoffPlan(edits: readonly Edit[], threads: readonly AgentThread[], head: string | null): HandoffPlan {
  const plan: HandoffPlan = { done: [], back: [], verified: [] }
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  for (const edit of edits) {
    if (!edit.opencode || edit.opencode.verified) continue
    const thread = byId.get(edit.opencode.thread)
    if (!thread) continue
    const outcome = handoffOutcome(thread)
    if (outcome === "failed") plan.back.push(edit)
    else if (outcome === "done" && edit.kind === "hand") plan.verified.push(edit)
    // ✅ before the push loads would drop the edits from a diff that does not show the change yet.
    else if (outcome === "done" && head !== null && head !== edit.base) plan.done.push(edit)
  }
  return plan
}

export interface HandoffSettlerDeps {
  source: () => string
  edits: Pick<EditsState, "list" | "upsert" | "drop">
  threads: () => readonly AgentThread[]
  head: () => string | null
  toast: Pick<ToastState, "show">
  render: () => void
  store?: {
    writeEdit: (source: string, edit: Edit) => Promise<void>
    deleteEdit: (source: string, id: string) => Promise<void>
  }
}

/**
 * `check()` after each frame: it reads what changed (a thread's reaction, a
 * pushed head) and settles the marked edits, one settle at a time, so a
 * frame drawn while the store is written does not settle the same edits
 * twice.
 */
export function createHandoffSettler(deps: HandoffSettlerDeps) {
  let settling = false
  const store = deps.store ?? { writeEdit: writeStoredEdit, deleteEdit: deleteStoredEdit }
  const settle = async (plan: HandoffPlan): Promise<void> => {
    const source = deps.source()
    for (const edit of plan.done) await store.deleteEdit(source, edit.id)
    const back = plan.back.map(({ opencode: _, ...edit }): Edit => edit)
    const verified = plan.verified.map((edit): Edit => ({ ...edit, opencode: { ...edit.opencode!, verified: true } }))
    for (const edit of [...back, ...verified]) await store.writeEdit(source, edit)
    deps.edits.drop(plan.done.map((edit) => edit.id))
    deps.edits.upsert([...back, ...verified])
    const finished = plan.done.length + plan.verified.length
    if (finished > 0) deps.toast.show(`${plural(finished, "edit", "edits")} handed off, done`, "success")
    if (back.length > 0) deps.toast.show(`${plural(back.length, "edit", "edits")} back from opencode: pending again`, "info")
  }
  return {
    check(): void {
      if (settling) return
      const edits = deps.edits.list()
      if (!edits.some((edit) => edit.opencode && !edit.opencode.verified)) return
      const plan = handoffPlan(edits, deps.threads(), deps.head())
      if (plan.done.length + plan.back.length + plan.verified.length === 0) return
      settling = true
      void settle(plan)
        .catch((error) => deps.toast.show(`Could not settle the edits with opencode: ${error instanceof Error ? error.message : error}`, "error"))
        .finally(() => {
          settling = false
          deps.render()
        })
    },
  }
}

type HandoffContext = Pick<AppKeyContext, "getState" | "agentThreads" | "agentDispatch" | "edits" | "toast" | "render">

async function handOver(ctx: HandoffContext, edits: readonly Edit[], mode: HandoffMode, writeEdit?: HandoffDeps["writeEdit"]): Promise<boolean> {
  const { agentThreads, agentDispatch, edits: state } = ctx
  if (!agentThreads || !agentDispatch || !state) return false
  try {
    const thread = await handToOpencode({ source: ctx.getState().source, agentThreads, dispatch: agentDispatch, edits: state, writeEdit }, edits, mode)
    if (!thread) return false
    ctx.toast.show(`${plural(edits.length, "edit", "edits")} with opencode`, "success")
    return true
  } catch (error) {
    ctx.toast.show(`Could not hand the edits to opencode: ${error instanceof Error ? error.message : error}`, "error")
    return false
  } finally {
    ctx.render()
  }
}

/**
 * `v` in the sync preview's Edits section: every pending edit riff alone
 * has, handed to opencode in one thread. The preview closes first, since
 * choosing a session may need the session picker.
 */
export async function handOffPendingEdits(ctx: HandoffContext & { closePreview: () => void; writeEdit?: HandoffDeps["writeEdit"] }): Promise<boolean> {
  const edits = ownPendingEdits(ctx.edits?.list() ?? [])
  if (edits.length === 0) {
    ctx.toast.show("No pending edit to hand to opencode", "info")
    ctx.render()
    return false
  }
  ctx.closePreview()
  ctx.render()
  return handOver(ctx, edits, "pr", ctx.writeEdit)
}

/** `gv` (local mode): the hand edits opencode has not been handed yet. */
export async function handOffHandEdits(ctx: HandoffContext & { writeEdit?: HandoffDeps["writeEdit"] }): Promise<boolean> {
  if (ctx.getState().appMode !== "local") return false
  const edits = unverifiedHandEdits(ctx.edits?.list() ?? [])
  if (edits.length === 0) {
    ctx.toast.show("No hand edit to hand to opencode", "info")
    ctx.render()
    return false
  }
  return handOver(ctx, edits, "local", ctx.writeEdit)
}
