/**
 * `ge` / `gE` keeping what the reader changes (spec 122): which review keeps
 * edits, the confirm before `jj new`, the editor in place or in a tmux
 * window, and the toast after. Where nvim opens and what is kept is
 * `open.ts`'s; a review that keeps nothing (file mode, a fork's PR, a PR
 * with no clone) is left to `ge` as it was.
 */

import type { AppState } from "../../state"
import type { EditFiles } from "../../storage/edits"
import { hasReviewStore } from "../../storage/pr-store"
import { workingCopyOf } from "../../providers/local"
import type { ConfirmState } from "../confirm/state"
import type { ToastState } from "../toast/state"
import { EditorNotOpened, type EditOpener } from "./capture"
import { captureLocalEdit, capturePrEdit, captureToast, type CaptureOutcome, type LocalCaptureDeps, type PrCaptureDeps } from "./open"
import type { EditsState } from "./state"
import { liveStarterDeps } from "../agent-threads/start-session"
import { editorCommand, editorWords } from "../../utils/editor/spawn"
import { openInTmuxWindowUntilClosed } from "../../utils/editor/tmux"

export type TmuxWindowOpener = (
  path: string,
  lineNumber: number | undefined,
  opts: { cwd?: string }
) => Promise<{ ok: true; closed: Promise<void> } | { ok: false; error: string }>

export interface KeepEditsContext {
  getState: () => Pick<AppState, "appMode" | "prInfo" | "source">
  getHeadSha: () => string
  /** The local review's target; edits are kept only for this workspace's own `@`. */
  target?: string
  edits: Pick<EditsState, "load">
  files: Pick<EditFiles, "loadEdits" | "replaceFileEdits">
  confirm: Pick<ConfirmState, "show" | "close">
  /** Reloads the review after `jj new`. */
  reload: () => Promise<void>
  toast: Pick<ToastState, "show" | "clear" | "current">
  render: () => void
  /** Settles once the editor may have the terminal. */
  suspendRenderer: () => void | Promise<void>
  resumeRenderer: () => void | Promise<void>
  workspace: PrCaptureDeps
  local: LocalCaptureDeps
  /** Runs the editor in the terminal riff gives up while it runs. */
  spawnEditor: (argv: string[], cwd: string) => Promise<void>
  tmuxWindow: TmuxWindowOpener
  editorCommand: () => string
}

export type EditsMode = "pr" | "local"

/** Whether `ge` keeps edits here, and as which kind; null leaves it to `ge` as it was. */
export function editsMode(ctx: Pick<KeepEditsContext, "getState" | "getHeadSha" | "target">): EditsMode | null {
  const { appMode, prInfo, source } = ctx.getState()
  if (!hasReviewStore(source)) return null
  if (appMode === "pr") {
    if (!prInfo || !ctx.getHeadSha()) return null
    const fork = (prInfo.headRepoOwner && prInfo.headRepoOwner !== prInfo.owner) || (prInfo.headRepoName && prInfo.headRepoName !== prInfo.repo)
    return fork ? null : "pr"
  }
  return workingCopyOf(ctx.target) === "@" ? "local" : null
}

/** A toast that goes after `ms`, unless another took its place. */
function flash(ctx: KeepEditsContext, message: string, variant: "info" | "success" | "error", ms = 3000): void {
  ctx.toast.show(message, variant)
  ctx.render()
  setTimeout(() => {
    if (ctx.toast.current()?.message !== message) return
    ctx.toast.clear()
    ctx.render()
  }, ms)
}

function editorArgv(ctx: KeepEditsContext, path: string, line?: number): string[] {
  const editor = ctx.editorCommand()
  return line && line > 0 ? [...editorWords(editor), `+${line}`, path] : [...editorWords(editor), path]
}

function opener(ctx: KeepEditsContext, line: number | undefined, tmux: boolean, shown: string) {
  return (absolute: string, cwd: string): EditOpener =>
    tmux
      ? async () => {
          const opened = await ctx.tmuxWindow(absolute, line, { cwd })
          if (!opened.ok) throw new EditorNotOpened(`tmux: ${opened.error}`)
          flash(ctx, `Opened ${shown} in a new tmux window; edits are kept when it closes`, "info")
          await opened.closed
        }
      : async () => {
          ctx.toast.clear()
          await ctx.suspendRenderer()
          try {
            await ctx.spawnEditor(editorArgv(ctx, absolute, line), cwd).catch((error: unknown) => {
              throw new EditorNotOpened(error instanceof Error ? error.message : String(error))
            })
          } finally {
            ctx.resumeRenderer()
            ctx.render()
          }
        }
}

function askNewChange(ctx: KeepEditsContext): Promise<boolean> {
  return new Promise((resolve) => {
    const answer = (yes: boolean) => () => {
      ctx.confirm.close()
      ctx.render()
      resolve(yes)
    }
    ctx.confirm.show({
      title: "New change for your edits?",
      message: "@ is one of the changes under review. Start a new change so your edits sit apart from it?",
      details: "y: jj new, then edit · n: edit @ as it is, the edits only marked",
      onConfirm: answer(true),
      onCancel: answer(false),
    })
    ctx.render()
  })
}

/**
 * Opens `filename` keeping what the reader changes, or returns false when
 * this review keeps no edits there and `ge` should open it as it always has.
 */
export async function openKeepingEdits(
  ctx: KeepEditsContext,
  filename: string,
  line: number | undefined,
  opts: { tmux?: boolean } = {}
): Promise<boolean> {
  const mode = editsMode(ctx)
  if (!mode) return false
  const editor = opener(ctx, line, opts.tmux === true, filename)
  const store = { source: ctx.getState().source, files: ctx.files }

  let outcome: CaptureOutcome
  if (mode === "pr") {
    const { owner, repo, headRef } = ctx.getState().prInfo!
    outcome = await capturePrEdit(
      {
        ...store,
        pr: { owner, repo, headRef },
        head: ctx.getHeadSha(),
        path: filename,
        editor,
        onWait: () => {
          ctx.toast.show("Waiting for the edit workspace: another edit or apply is using it", "info")
          ctx.render()
        },
        progress: (step) => {
          ctx.toast.show(`Opening ${filename}: ${step}…`, "info")
          ctx.render()
        },
      },
      ctx.workspace
    )
    if (outcome.kind === "no-clone") return false
  } else {
    outcome = await captureLocalEdit(
      { ...store, path: filename, editor, confirmNewChange: () => askNewChange(ctx), reload: ctx.reload },
      ctx.local
    )
  }

  await ctx.edits.load()
  const said = captureToast(outcome)
  if (said) flash(ctx, said.message, said.variant, said.variant === "error" ? 5000 : 3000)
  else {
    ctx.toast.clear()
    ctx.render()
  }
  return true
}

async function spawnEditor(argv: string[], cwd: string): Promise<void> {
  const proc = Bun.spawn(argv, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
  await proc.exited
}

/** The processes `ge` runs, for the app; tests hand in their own. */
export function liveKeepEditsDeps(): Pick<KeepEditsContext, "workspace" | "local" | "spawnEditor" | "tmuxWindow" | "editorCommand"> {
  return {
    workspace: { findClone: liveStarterDeps.findClone, exec: liveStarterDeps.exec, exists: liveStarterDeps.exists, cwd: liveStarterDeps.cwd },
    local: { exec: liveStarterDeps.exec, cwd: process.cwd() },
    spawnEditor,
    tmuxWindow: (path, line, opts) => openInTmuxWindowUntilClosed(path, line, opts),
    editorCommand,
  }
}
