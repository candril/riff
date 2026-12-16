/**
 * Edits verified by opencode (spec 122, Verified by opencode): instead of
 * riff applying the pending edits blindly, the review's opencode session is
 * handed all of them in one agent thread, applies them in its checkout,
 * builds, runs the tests they touch and pushes only when green. In local
 * mode the hand edits are already in the working copy, so it only builds
 * and tests them there.
 *
 * The edits stay in the store, marked with the thread, until it ends: ✅ on
 * a PR drops each edit once the loaded head carries it, ✅ locally marks the
 * hand edits verified, ❌ or a stop hands them back as plain edits.
 */

import { sendAgentMessage, type AgentComposeDeps } from "../agent-threads/compose"
import { reactionState, type AgentThread, type AgentThreadAnchor } from "../agent-threads/types"
import type { StoredAgentThread } from "../../storage/agent-threads"
import { writeEdit as writeStoredEdit, deleteEdit as deleteStoredEdit } from "../../storage/edits"
import { editDiffBlock } from "../../storage/edits-md"
import { findAnchoredBlock } from "../../utils/line-drift"
import { hashLine, hashLines } from "../../utils/line-hash"
import type { AppKeyContext } from "../../app/key-context"
import type { ToastState } from "../toast/state"
import { editThreadAnchor } from "./hand-to-opencode"
import { ownPendingEdits, unverifiedHandEdits, type EditsState } from "./state"
import type { EditFileLines } from "./drift"
import type { Edit } from "./types"

export type VerifyMode = "pr" | "local"

/** The words the riff-threads skill knows such a thread by. */
export const VERIFY_HEADING = "Verify these edits"

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * `/opencode`, what to do, how to answer, and the edits as ```diff blocks.
 * The answer is one line because riff shows it in the thread and reads only
 * the reaction.
 */
export function verifyMessage(edits: readonly Edit[], mode: VerifyMode): string {
  const what =
    mode === "pr"
      ? [
          `${VERIFY_HEADING} from the review: apply them to the current head in your checkout, build, and run the tests they affect.`,
          "Push only when all of it is green.",
          'React 👀 as you start; then ✅ and one line, the commit id and "tests green", or ❌ and one line, what failed.',
        ]
      : [
          `${VERIFY_HEADING} in the working copy: they are already there. Build and run the tests they affect; do not commit or push.`,
          'React 👀 as you start; then ✅ and one line, "tests green", or ❌ and one line, what failed.',
        ]
  return ["/opencode", "", ...what, "", ...edits.map(editDiffBlock).join("\n\n").split("\n")].join("\n")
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
export function verifyAnchor(edits: readonly Edit[]): AgentThreadAnchor | null {
  if (edits.length !== 1) return null
  const edit = edits[0]!
  return edit.kind === "hand" ? handEditAnchor(edit) : editThreadAnchor(edit)
}

export interface VerifyDeps extends AgentComposeDeps {
  edits: Pick<EditsState, "upsert">
  /** The store's write, bound to the review; tests pass their own. */
  writeEdit?: (source: string, edit: Edit) => Promise<void>
}

/**
 * Starts the thread the way the agent composer does, so the session is the
 * review's, or picked now (spec 121), then marks each edit with it. Null,
 * every edit left as it was, when no thread was made.
 */
export async function verifyWithOpencode(deps: VerifyDeps, edits: readonly Edit[], mode: VerifyMode): Promise<StoredAgentThread | null> {
  if (edits.length === 0) return null
  const thread = await sendAgentMessage(deps, { kind: "new", anchor: verifyAnchor(edits) }, verifyMessage(edits, mode))
  if (!thread) return null
  const marked = edits.map((edit): Edit => ({ ...edit, opencode: { thread: thread.id } }))
  const write = deps.writeEdit ?? writeStoredEdit
  for (const edit of marked) await write(deps.source, edit)
  deps.edits.upsert(marked)
  return thread
}

export type VerifyOutcome = "running" | "green" | "failed"

/**
 * What the thread says of the edits: opencode's ❌, a failed or stopped
 * thread, or riff's agent answering in its place (the session picker was
 * dismissed) hand them back; ✅ is green; anything else is still running.
 */
export function verifyOutcome(thread: Pick<AgentThread, "messages" | "state">): VerifyOutcome {
  const reacted = reactionState(thread.messages)
  if (reacted === "failed" || thread.state === "failed") return "failed"
  if (reacted === "done") return "green"
  if (thread.messages.at(-1)?.author === "riff") return "failed"
  return "running"
}

/**
 * Whether the loaded head carries a pending edit: a head other than the one
 * it was made on, with its written lines found near where it wrote them (or,
 * for a deletion, its removed lines gone). Unknown files never count.
 */
export function editLanded(edit: Edit, head: string | null, lines: EditFileLines): boolean {
  if (head === null || head === edit.base) return false
  const file = lines(edit.path)
  if (file === undefined) return false
  if (edit.after.length === 0) return file === null || findAnchoredBlock(edit.startLine, edit.beforeHash, edit.before.length, file) === null
  if (file === null) return false
  return findAnchoredBlock(edit.startLine, hashLines(edit.after), edit.after.length, file) !== null
}

export interface VerifyPlan {
  /** Pending edits whose thread ended ✅ and that the head carries: they leave the store. */
  landed: Edit[]
  /** Edits whose thread failed or was stopped: plain edits again. */
  back: Edit[]
  /** Hand edits whose thread ended ✅: kept, marked verified. */
  verified: Edit[]
}

/**
 * What to do with each edit marked with a thread, from the threads as
 * loaded. An edit whose thread is not among them is left: the threads may
 * not have loaded yet.
 */
export function verifyPlan(edits: readonly Edit[], threads: readonly AgentThread[], head: string | null, lines: EditFileLines): VerifyPlan {
  const plan: VerifyPlan = { landed: [], back: [], verified: [] }
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  for (const edit of edits) {
    if (!edit.opencode || edit.opencode.verified) continue
    const thread = byId.get(edit.opencode.thread)
    if (!thread) continue
    const outcome = verifyOutcome(thread)
    if (outcome === "failed") plan.back.push(edit)
    else if (outcome === "green" && edit.kind === "hand") plan.verified.push(edit)
    else if (outcome === "green" && editLanded(edit, head, lines)) plan.landed.push(edit)
  }
  return plan
}

export interface VerifySettlerDeps {
  source: () => string
  edits: Pick<EditsState, "list" | "upsert" | "drop">
  threads: () => readonly AgentThread[]
  head: () => string | null
  lines: () => EditFileLines
  toast: Pick<ToastState, "show">
  render: () => void
  store?: {
    writeEdit: (source: string, edit: Edit) => Promise<void>
    deleteEdit: (source: string, id: string) => Promise<void>
  }
}

/**
 * `check()` after each frame: it reads what changed (a thread's reaction, a
 * pushed head, a file read) and settles the marked edits, one settle at a
 * time, so a frame drawn while the store is written does not settle the
 * same edits twice.
 */
export function createVerifySettler(deps: VerifySettlerDeps) {
  let settling = false
  const store = deps.store ?? { writeEdit: writeStoredEdit, deleteEdit: deleteStoredEdit }
  const settle = async (plan: VerifyPlan): Promise<void> => {
    const source = deps.source()
    for (const edit of plan.landed) await store.deleteEdit(source, edit.id)
    const back = plan.back.map(({ opencode: _, ...edit }): Edit => edit)
    const verified = plan.verified.map((edit): Edit => ({ ...edit, opencode: { ...edit.opencode!, verified: true } }))
    for (const edit of [...back, ...verified]) await store.writeEdit(source, edit)
    deps.edits.drop(plan.landed.map((edit) => edit.id))
    deps.edits.upsert([...back, ...verified])
    if (plan.landed.length > 0) deps.toast.show(`${plural(plan.landed.length, "edit", "edits")} landed`, "success")
    if (plan.verified.length > 0) deps.toast.show(`${plural(plan.verified.length, "hand edit", "hand edits")} verified: tests green`, "success")
    if (back.length > 0) deps.toast.show(`opencode did not verify ${plural(back.length, "edit", "edits")}: back to pending`, "info")
  }
  return {
    check(): void {
      if (settling) return
      const edits = deps.edits.list()
      if (!edits.some((edit) => edit.opencode && !edit.opencode.verified)) return
      const plan = verifyPlan(edits, deps.threads(), deps.head(), deps.lines())
      if (plan.landed.length + plan.back.length + plan.verified.length === 0) return
      settling = true
      void settle(plan)
        .catch((error) => deps.toast.show(`Could not settle the verified edits: ${error instanceof Error ? error.message : error}`, "error"))
        .finally(() => {
          settling = false
          deps.render()
        })
    },
  }
}

type VerifyContext = Pick<AppKeyContext, "getState" | "agentThreads" | "agentDispatch" | "edits" | "toast" | "render">

async function handOver(ctx: VerifyContext, edits: readonly Edit[], mode: VerifyMode, writeEdit?: VerifyDeps["writeEdit"]): Promise<boolean> {
  const { agentThreads, agentDispatch, edits: state } = ctx
  if (!agentThreads || !agentDispatch || !state) return false
  try {
    const thread = await verifyWithOpencode({ source: ctx.getState().source, agentThreads, dispatch: agentDispatch, edits: state, writeEdit }, edits, mode)
    if (!thread) return false
    ctx.toast.show(`${plural(edits.length, "edit", "edits")} with opencode to verify`, "success")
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
export async function verifyPendingEdits(ctx: VerifyContext & { closePreview: () => void; writeEdit?: VerifyDeps["writeEdit"] }): Promise<boolean> {
  const edits = ownPendingEdits(ctx.edits?.list() ?? [])
  if (edits.length === 0) {
    ctx.toast.show("No pending edit to verify", "info")
    ctx.render()
    return false
  }
  ctx.closePreview()
  ctx.render()
  return handOver(ctx, edits, "pr", ctx.writeEdit)
}

/** Verify hand edits (local mode): the hand edits opencode has not been handed, built and tested where they are. */
export async function verifyHandEdits(ctx: VerifyContext & { writeEdit?: VerifyDeps["writeEdit"] }): Promise<boolean> {
  if (ctx.getState().appMode !== "local") return false
  const edits = unverifiedHandEdits(ctx.edits?.list() ?? [])
  if (edits.length === 0) {
    ctx.toast.show("No hand edit to verify", "info")
    ctx.render()
    return false
  }
  return handOver(ctx, edits, "local", ctx.writeEdit)
}