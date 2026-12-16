/**
 * Apply from the sync preview (spec 122): runs the batch in the edit
 * workspace under its lock, shows each step on the preview's status line,
 * asks before the push, and settles the store afterwards: applied edits
 * are deleted, edits that do not place are marked `✗`, and everything else
 * stays pending.
 */

import type { ConfirmDialogState } from "../confirm/state"
import type { ToastState } from "../toast/state"
import type { SyncPreviewState } from "../sync-preview/state"
import { ownPendingEdits, type EditsState } from "./state"
import type { Edit } from "./types"
import { applyEdits, type ApplyDeps, type ApplyOutcome, type ApplyTarget, type PushPlan } from "./apply"
import type { Unplaced } from "./placement"
import { editWorkspaceKey, withEditWorkspace } from "./workspace-lock"
import { liveStarterDeps } from "../agent-threads/start-session"
import { sessionCandidatesFor } from "../../providers/opencode/cardo"

export interface ApplyEditsContext {
  /** Null when the review is no PR, or a fork's, whose branch riff cannot push. */
  target: () => Promise<ApplyTarget | null>
  source: () => string
  edits: Pick<EditsState, "list" | "upsert" | "drop">
  store: {
    writeEdit: (source: string, edit: Edit) => Promise<void>
    deleteEdit: (source: string, id: string) => Promise<void>
  }
  syncPreview: Pick<SyncPreviewState, "startApply" | "setStatus" | "finishApply">
  confirm: { show: (dialog: ConfirmDialogState) => void; close: () => void }
  toast: Pick<ToastState, "show">
  render: () => void
  /** The refresh and the settler's refetch a push calls for. */
  afterPush: () => Promise<void>
  deps: Omit<ApplyDeps, "progress" | "confirm">
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

/** The push confirm: what the push sends, and what it does to the branch. */
export function pushConfirm(plan: PushPlan): Pick<ConfirmDialogState, "title" | "message" | "details"> {
  const lines = plan.commits.map((c) => `${c.changeId} ${c.description || "(no description)"}${plan.remainder?.changeId === c.changeId ? "  (new)" : ""}`)
  if (plan.unplaced.length > 0) lines.push("", `${plural(plan.unplaced.length, "edit")} do not apply and stay pending.`)
  if (plan.staleCheckouts.length > 0) {
    lines.push("", "Left stale until jj workspace update-stale:", ...plan.staleCheckouts)
  }
  const message = plan.own
    ? `${plural(plan.placed.length, "edit")} absorbed into your commits. The push rewrites ${plan.bookmark} on origin.`
    : `${plural(plan.placed.length, "edit")} in one new commit on top of ${plan.bookmark}, pushed as a fast-forward.`
  return { title: `Push to ${plan.bookmark}?`, message, details: lines.join("\n") }
}

function outcomeStatus(outcome: ApplyOutcome, target: ApplyTarget): { tone: "error" | "done"; text: string } {
  switch (outcome.kind) {
    case "no-clone":
      return { tone: "error", text: `No clone of ${target.owner}/${target.repo} to apply in` }
    case "failed":
      return { tone: "error", text: outcome.reason }
    case "nothing-applies":
      return { tone: "error", text: "No edit applies to the head" }
    case "declined":
      return { tone: "done", text: "Not pushed; the edits stay pending" }
    case "pushed": {
      const left = outcome.plan.unplaced.length
      return { tone: "done", text: `Pushed ${plural(outcome.plan.placed.length, "edit")} to ${target.headRef}${left ? `, ${left} ✗` : ""}` }
    }
  }
}

const unplacedOf = (outcome: ApplyOutcome): Unplaced[] =>
  outcome.kind === "failed" || outcome.kind === "nothing-applies" ? outcome.unplaced : outcome.kind === "declined" || outcome.kind === "pushed" ? outcome.plan.unplaced : []

export async function handleApplyEdits(ctx: ApplyEditsContext): Promise<void> {
  const say = (tone: "progress" | "error" | "done", text: string) => {
    ctx.syncPreview.setStatus({ tone, text })
    ctx.render()
  }
  const target = await ctx.target()
  if (!target) return say("error", "Edits apply only to a PR whose branch is on origin")
  // Those with opencode are its to apply: applying them here too would land them twice.
  const pending = ownPendingEdits(ctx.edits.list())
  if (pending.length === 0) return say("error", "No edits to apply")
  // Read once: the batch lands on, and is recorded under, the review it started on.
  const source = ctx.source()

  ctx.syncPreview.startApply()
  say("progress", "Applying…")
  const confirm = (plan: PushPlan) =>
    new Promise<boolean>((resolve) => {
      const answer = (yes: boolean) => {
        ctx.confirm.close()
        resolve(yes)
        ctx.render()
      }
      ctx.confirm.show({ ...pushConfirm(plan), onConfirm: () => answer(true), onCancel: () => answer(false) })
      ctx.render()
    })

  try {
    const outcome = await withEditWorkspace(
      editWorkspaceKey(target),
      () => applyEdits(target, pending, { ...ctx.deps, confirm, progress: (step) => say("progress", step) }),
      { onWait: () => say("progress", "Waiting for the edit workspace") }
    )

    const failed = unplacedOf(outcome).map(({ edit, reason }): Edit => ({ ...edit, state: { kind: "failed", reason } }))
    for (const edit of failed) await ctx.store.writeEdit(source, edit)
    ctx.edits.upsert(failed)

    if (outcome.kind === "pushed") {
      const applied = outcome.plan.placed.map(({ edit }) => edit.id)
      for (const id of applied) await ctx.store.deleteEdit(source, id)
      ctx.edits.drop(applied)
    }

    const status = outcomeStatus(outcome, target)
    say(status.tone, status.text)
    if (outcome.kind === "pushed") {
      ctx.toast.show(status.text, "success")
      void ctx.afterPush()
    } else if (status.tone === "error") {
      ctx.toast.show(status.text, "error")
    }
  } catch (error) {
    say("error", `Apply failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    ctx.syncPreview.finishApply()
    ctx.render()
  }
}

/** Reads a file in the edit workspace; a file the head does not have reads as null. */
async function readWorkspaceFile(path: string): Promise<string | null> {
  const file = Bun.file(path)
  return (await file.exists()) ? file.text() : null
}

/** The real clone, jj and files; cardo for the checkouts absorb would leave stale. */
export function liveApplyDeps(prUrl: () => string | null): Omit<ApplyDeps, "progress" | "confirm"> {
  return {
    ...liveStarterDeps,
    readFile: readWorkspaceFile,
    writeFile: async (path, text) => {
      await Bun.write(path, text)
    },
    checkouts: async () => {
      const url = prUrl()
      return url ? (await sessionCandidatesFor(url)).checkouts : []
    },
  }
}
