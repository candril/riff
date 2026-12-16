/**
 * External tools handlers (ge to open in editor, gd to open in diff viewer)
 *
 * Handles opening files in external editors and diff viewers.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import type { AppState } from "../../state"
import type { VimCursorState } from "../../vim-diff/types"
import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import { treeRowsOf } from "../../components"
import { editorCommand, editorWords, openFileInEditor } from "../../utils/editor/spawn"
import { openInTmuxWindow, openInTmuxPane, insideTmux } from "../../utils/editor/tmux"
import { openExternalDiffViewer, diffCommand, writeSnapshotFile } from "../../utils/editor/diff-viewer"
import { unlink } from "node:fs/promises"
import { getFileContent, getOldFileContent } from "../../providers/local"
import type { FileContentResult } from "../../providers/github/types"
import { getPrFileContent, getPrBaseFileContent } from "../../providers/github/content"
import { findLocalRepoPath, checkoutPR } from "../../utils/repo-path"
import { loadConfig } from "../../config"
import type { ToastState } from "../toast/state"
import { openKeepingEdits, type KeepEditsContext } from "../edits/ge"
import { fileIn, NO_CHECKOUT, withCheckout, type Checkout, type CheckoutDeps } from "./checkout"
import { liveStarterDeps } from "../agent-threads/start-session"

/** The processes the handlers run and what they read; the app's are live, tests hand in their own. */
export interface ExternalToolsIo {
  checkout: CheckoutDeps
  /** Runs a command in the terminal riff gives up while it runs. */
  spawn: (argv: string[], cwd: string) => Promise<void>
  tmuxWindow: typeof openInTmuxWindow
  tmuxPane: typeof openInTmuxPane
  insideTmux: () => boolean
  /** The file at the revision riff shows, for a snapshot. */
  fetchHead?: (ctx: ExternalToolsContext, filename: string) => Promise<FileContentResult>
  /** Both sides of the file, for `gd`. */
  fileVersions?: (ctx: ExternalToolsContext, filename: string) => Promise<FileVersions>
}

export function liveExternalToolsIo(checkout: Partial<CheckoutDeps> = {}): ExternalToolsIo {
  return {
    checkout: { exec: liveStarterDeps.exec, exists: existsSync, cwd: process.cwd(), ...checkout },
    spawn: async (argv, cwd) => {
      const proc = Bun.spawn(argv, { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
      await proc.exited
    },
    tmuxWindow: openInTmuxWindow,
    tmuxPane: openInTmuxPane,
    insideTmux,
  }
}

export interface ExternalToolsContext {
  // State access
  getState: () => AppState
  setState: (updater: (s: AppState) => AppState) => void
  // Vim state
  getVimState: () => VimCursorState
  // Line mapping
  getLineMapping: () => DiffLineMapping
  // Render
  render: () => void
  toast: Pick<ToastState, "show" | "clear">
  // Renderer control
  /** Settles once an editor may have the terminal. */
  suspendRenderer: () => void | Promise<void>
  resumeRenderer: () => void | Promise<void>
  /** SHA of the PR head riff loaded the diff at. Empty in local mode.
   *  Passing it spares a `gh pr view` (GraphQL) per file open. */
  getHeadSha: () => string
  // Options for local diff target
  options: { target?: string }
  /** Keeps what `ge` and `gE` change (spec 122); absent where nothing is kept, as in file mode. */
  keepEdits?: KeepEditsContext
  /** Where files open and how; riff's own directory and processes when absent. */
  io?: ExternalToolsIo
}

const ioOf = (ctx: ExternalToolsContext): ExternalToolsIo => ctx.io ?? liveExternalToolsIo()

/** `withCheckout` for this review, saying why the edit workspace could not be used. */
function inCheckout<T>(ctx: ExternalToolsContext, holds: boolean, shown: string, body: (checkout: Checkout | null) => Promise<T>): Promise<T> {
  return withCheckout(ctx.getState(), ctx.getHeadSha(), ioOf(ctx).checkout, body, {
    holds,
    onFailed: (reason) => toast(ctx, `Edit workspace: ${reason}`, "error", 4000),
    progress: (step) => {
      ctx.toast.show(`Opening ${shown}: ${step}…`, "info")
      ctx.render()
    },
  })
}

/**
 * Get the current file to operate on based on context.
 * Returns [filename, lineNumber] or [null, undefined] if no file selected.
 */
type CursorContext = Pick<ExternalToolsContext, "getState" | "getLineMapping" | "getVimState">

function getCurrentFile(ctx: CursorContext): [string | null, number | undefined] {
  const state = ctx.getState()
  const lineMapping = ctx.getLineMapping()
  const vimState = ctx.getVimState()

  if (state.focusedPanel === "tree") {
    // From file tree - use highlighted file
    const flatItems = treeRowsOf(state)
    const highlightedItem = flatItems[state.treeHighlightIndex]
    if (highlightedItem && !highlightedItem.node.isDirectory) {
      return [highlightedItem.node.path, undefined]
    }
  } else if (state.selectedFileIndex !== null) {
    // Single file view - use selected file
    const file = state.files[state.selectedFileIndex]
    if (file) {
      const currentLine = lineMapping.getLine(vimState.line)
      const lineNumber = currentLine?.newLineNum ?? undefined
      return [file.filename, lineNumber]
    }
  } else {
    // All files view - use file at cursor
    const currentLine = lineMapping.getLine(vimState.line)
    if (currentLine?.filename) {
      const lineNumber = currentLine.newLineNum ?? undefined
      return [currentLine.filename, lineNumber]
    }
  }

  return [null, undefined]
}

/** The file `ge` would open: the tree's highlighted one, the selected one, or the one at the cursor. */
export function currentFilePath(ctx: CursorContext): string | null {
  return getCurrentFile(ctx)[0]
}

/** The path of the file under the cursor, toasted, as nvim's Ctrl-g shows it. */
export function showFilePath(ctx: CursorContext & Pick<ExternalToolsContext, "toast" | "render">): void {
  const path = currentFilePath(ctx)
  if (!path) return
  ctx.toast.show(path, "info")
  ctx.render()
}

/**
 * Open the real file in $EDITOR in its checkout and block until it exits.
 *
 * Preferred over a snapshot wherever a checkout has the file: edits to a
 * temp copy are silently discarded when the editor closes, and a temp copy
 * has no project around it for a language server to find.
 */
async function openInPlace(
  ctx: ExternalToolsContext,
  absolute: string,
  cwd: string,
  lineNumber?: number,
): Promise<void> {
  const editor = editorCommand()
  const args = lineNumber ? [...editorWords(editor), `+${lineNumber}`, absolute] : [...editorWords(editor), absolute]

  await ctx.suspendRenderer()
  try {
    await ioOf(ctx).spawn(args, cwd)
  } finally {
    ctx.resumeRenderer()
    ctx.render()
  }
}

/** A read-only snapshot of the file at the head, for when no checkout has it. */
async function openSnapshot(ctx: ExternalToolsContext, filename: string, lineNumber?: number): Promise<void> {
  const fetched = await fetchHead(ctx, filename)
  if (!fetched.ok) {
    toast(ctx, `Could not read ${filename} — ${fetched.error}`, "error", 4000)
    return
  }
  toast(ctx, `${filename}: ${NO_CHECKOUT}`, "info")
  await ctx.suspendRenderer()
  try {
    await openFileInEditor(filename, fetched.content, lineNumber)
  } finally {
    ctx.resumeRenderer()
    ctx.render()
  }
}

/**
 * Open a specific file at a specific line in $EDITOR (spec 043), or the
 * first of a link's readings that exists (spec 057). Used for jumping from a
 * CI check annotation or a followed link to its source location.
 *
 * The file opens in its checkout (`checkout.ts`): on a PR with a clone, the
 * edit workspace at the head, nothing kept of what changes there; else the
 * repo riff runs in, when it shows what riff does. Without one, a read-only
 * snapshot fetched at the head.
 */
export async function handleOpenFileAtLine(
  ctx: ExternalToolsContext,
  filename: string | readonly string[],
  lineNumber: number,
): Promise<void> {
  const candidates = typeof filename === "string" ? [filename] : filename
  const shown = candidates[0]!
  const line = lineNumber > 0 ? lineNumber : undefined
  const opened = await inCheckout(ctx, true, shown, async (checkout) => {
    const absolute = fileIn(checkout, candidates, ioOf(ctx).checkout)
    if (!checkout || !absolute) return false
    ctx.toast.clear()
    await openInPlace(ctx, absolute, checkout.root, line)
    return true
  })
  if (!opened) await openSnapshot(ctx, shown, line)
}

/**
 * The file as it exists at the revision riff is showing. PR mode goes to
 * GitHub at the loaded head; local mode reads the working tree.
 */
function fetchHead(ctx: ExternalToolsContext, filename: string): Promise<FileContentResult> {
  return (ioOf(ctx).fetchHead ?? fetchHeadContent)(ctx, filename)
}

async function fetchHeadContent(
  ctx: ExternalToolsContext,
  filename: string,
): Promise<FileContentResult> {
  const { appMode, prInfo } = ctx.getState()
  if (appMode === "pr" && prInfo) {
    return getPrFileContent(
      prInfo.owner,
      prInfo.repo,
      prInfo.number,
      filename,
      ctx.getHeadSha(),
    )
  }
  const content = await getFileContent(filename)
  return content === null
    ? { ok: false, error: "not in the working tree" }
    : { ok: true, content }
}

/**
 * Open the current file in $EDITOR (ge)
 * Works from: single file view, all files view (file at cursor), file tree
 *
 * The working copy wins when it has the file — both because edits to a
 * snapshot are thrown away, and because it needs no network at all, so `ge`
 * keeps working when GitHub doesn't.
 */
export async function handleOpenFileInEditor(ctx: ExternalToolsContext): Promise<void> {
  const [filename, lineNumber] = getCurrentFile(ctx)

  if (!filename) {
    toast(ctx, "No file selected", "info", 2000)
    return
  }

  if (ctx.keepEdits && (await openKeepingEdits(ctx.keepEdits, filename, lineNumber))) return

  try {
    await handleOpenFileAtLine(ctx, filename, lineNumber ?? 0)
  } catch (err) {
    ctx.resumeRenderer()
    const msg = err instanceof Error ? err.message : "Unknown error"
    toast(ctx, `Error: ${msg}`, "error")
  }
}

function toast(
  ctx: ExternalToolsContext,
  message: string,
  variant: "info" | "error" | "success",
  ms = 3000,
): void {
  ctx.toast.show(message, variant)
  ctx.render()
  setTimeout(() => {
    ctx.toast.clear()
    ctx.render()
  }, ms)
}

/**
 * Both versions of the file the cursor is in, side by side in an editor
 * (spec 075): `gd` here, `gD` in a tmux pane beside riff.
 *
 * The new side is the working copy itself wherever riff can use it, so what
 * you change in the editor is a change to the file — the old side is always
 * a snapshot, since there is nothing to write back to.
 */
export async function handleDiffFileInEditor(
  ctx: ExternalToolsContext,
  opts: { tmux?: boolean } = {},
): Promise<void> {
  const [filename] = getCurrentFile(ctx)
  if (!filename) {
    toast(ctx, "No file selected", "info", 2000)
    return
  }
  const io = ioOf(ctx)
  if (opts.tmux && !io.insideTmux()) {
    toast(ctx, "Not running inside tmux", "info")
    return
  }

  ctx.toast.show(`Diffing ${filename}…`, "info")
  ctx.render()

  const versions = await (io.fileVersions ?? fileVersions)(ctx, filename)
  if (!versions.ok) {
    toast(ctx, `Could not read ${filename} — ${versions.error}`, "error", 4000)
    return
  }

  // The old side has nothing to write back to; it is a snapshot wherever riff runs.
  const oldPath = await writeSnapshotFile(`old-${filename.split("/").pop()}`, versions.old)

  await inCheckout(ctx, !opts.tmux, filename, async (checkout) => {
    const temps = [oldPath]
    const inPlace = fileIn(checkout, [filename], io.checkout)
    const newPath = inPlace ?? (await writeSnapshotFile(filename, versions.new))
    if (!inPlace) temps.push(newPath)
    const cwd = checkout && inPlace ? checkout.root : io.checkout.cwd
    const argv = diffCommand(loadConfig().editor.diff, oldPath, newPath)

    if (opts.tmux) {
      const opened = await io.tmuxPane(argv, { cwd, removeWhenClosed: temps })
      if (!opened.ok) {
        toast(ctx, `tmux: ${opened.error}`, "error")
        return
      }
      toast(ctx, inPlace ? `Diffing ${filename} in a tmux pane` : `Diffing ${filename} in a tmux pane: ${NO_CHECKOUT}`, inPlace ? "success" : "info", 2000)
      return
    }

    if (inPlace) ctx.toast.clear()
    else toast(ctx, `${filename}: ${NO_CHECKOUT}`, "info")
    await ctx.suspendRenderer()
    try {
      await io.spawn(argv, cwd)
    } catch (err) {
      toast(ctx, `Could not run the diff command: ${err instanceof Error ? err.message : err}`, "error", 4000)
    } finally {
      ctx.resumeRenderer()
      ctx.render()
      await Promise.all(temps.map((path) => unlink(path).catch(() => {})))
    }
  })
}

/**
 * The file as it is now and as it was before the change. In local mode the
 * "before" is the diff's own base; in PR mode it is the PR's.
 */
export type FileVersions = { ok: true; old: string; new: string } | { ok: false; error: string }

async function fileVersions(
  ctx: ExternalToolsContext,
  filename: string,
): Promise<FileVersions> {
  const { appMode, prInfo } = ctx.getState()
  if (appMode === "pr" && prInfo) {
    const { owner, repo, number, baseRef } = prInfo
    const [head, base] = await Promise.all([
      getPrFileContent(owner, repo, number, filename, ctx.getHeadSha()),
      getPrBaseFileContent(owner, repo, number, filename, baseRef, ctx.getHeadSha()),
    ])
    if (!head.ok) return { ok: false, error: head.error }
    // A file the PR adds has no base version; an empty left pane is the
    // truth about that, not a failure.
    return { ok: true, old: base.ok ? base.content : "", new: head.content }
  }

  const [newContent, oldContent] = await Promise.all([
    getFileContent(filename),
    getOldFileContent(filename, ctx.options.target),
  ])
  if (newContent === null) return { ok: false, error: "not in the working tree" }
  return { ok: true, old: oldContent ?? "", new: newContent }
}

/**
 * Open the current file in $EDITOR in a new tmux window (gE).
 *
 * Unlike `ge` this leaves riff running, so the diff stays on screen next to
 * the editor. Prefers the working copy — a file riff hands to another window
 * should be the one edits actually persist to — and only falls back to a
 * read-only PR snapshot when the working copy doesn't have it.
 */
export async function handleOpenFileInTmuxWindow(ctx: ExternalToolsContext): Promise<void> {
  const [filename, lineNumber] = getCurrentFile(ctx)
  if (!filename) {
    toast(ctx, "No file selected", "info")
    return
  }
  if (!ioOf(ctx).insideTmux()) {
    toast(ctx, "Not running inside tmux", "info")
    return
  }
  if (ctx.keepEdits && (await openKeepingEdits(ctx.keepEdits, filename, lineNumber, { tmux: true }))) return
  await handleOpenPathInTmuxWindow(ctx, filename, lineNumber)
}

/**
 * The same, for a path riff was pointed at rather than one it is showing —
 * a link followed out of the diff (spec 057).
 */
export async function handleOpenPathInTmuxWindow(
  ctx: ExternalToolsContext,
  filename: string | readonly string[],
  lineNumber?: number,
): Promise<void> {
  const io = ioOf(ctx)
  if (!io.insideTmux()) {
    toast(ctx, "Not running inside tmux", "info")
    return
  }
  const candidates = typeof filename === "string" ? [filename] : filename
  const shown = candidates[0]!

  const opened = await inCheckout(ctx, false, shown, async (checkout) => {
    const absolute = fileIn(checkout, candidates, io.checkout)
    if (!checkout || !absolute) return false
    const result = await io.tmuxWindow(absolute, lineNumber, { cwd: checkout.root })
    if (!result.ok) toast(ctx, `tmux: ${result.error}`, "error")
    else toast(ctx, `Opened ${shown} in a new tmux window`, "success", 2000)
    return true
  })
  if (opened) return

  const fetched = await fetchHead(ctx, shown)
  if (!fetched.ok) {
    toast(ctx, `Could not fetch ${shown} — ${fetched.error}`, "error", 4000)
    return
  }

  const snapshot = await writeSnapshotFile(shown, fetched.content)
  const result = await io.tmuxWindow(snapshot, lineNumber, { removeWhenClosed: true })
  if (!result.ok) {
    toast(ctx, `tmux: ${result.error}`, "error")
    return
  }
  toast(ctx, `Opened ${shown} in tmux: ${NO_CHECKOUT}`, "info")
}

/**
 * Open current file in an external diff viewer (difftastic, delta, nvim)
 */
export async function handleOpenExternalDiff(
  viewer: "difftastic" | "delta" | "nvim",
  ctx: ExternalToolsContext
): Promise<void> {
  const state = ctx.getState()
  const [filename] = getCurrentFile(ctx)

  if (!filename) {
    ctx.toast.show("No file selected", "info")
    ctx.render()
    return
  }

  const viewerNames = { difftastic: "difftastic", delta: "delta", nvim: "nvim diff" }
  ctx.toast.show(`Opening ${filename} in ${viewerNames[viewer]}...`, "info")
  ctx.render()

  try {
    let oldContent: string | null = null
    let newContent: string | null = null
    let failure = "no content on either side"

    const { appMode, prInfo } = ctx.getState()
    if (appMode === "pr" && prInfo) {
      // For PRs, fetch both base and head versions from GitHub
      const { owner, repo, number: prNumber, baseRef } = prInfo
      const [base, head] = await Promise.all([
        getPrBaseFileContent(owner, repo, prNumber, filename, baseRef, ctx.getHeadSha()),
        getPrFileContent(owner, repo, prNumber, filename, ctx.getHeadSha()),
      ])
      oldContent = base.ok ? base.content : null
      newContent = head.ok ? head.content : null
      // Both sides missing is the failure case; report the head's reason,
      // since a new file legitimately has no base.
      if (!head.ok) failure = head.error
    } else {
      // For local diffs, get old (HEAD/@-) and new (working copy) versions
      oldContent = await getOldFileContent(filename, ctx.options.target)
      newContent = await getFileContent(filename, ctx.options.target)
    }

    if (oldContent === null && newContent === null) {
      toast(ctx, `Could not fetch ${filename} — ${failure}`, "error", 4000)
      return
    }

    // Handle new files (no old content) or deleted files (no new content)
    oldContent = oldContent ?? ""
    newContent = newContent ?? ""

    // Suspend the TUI and open diff viewer
    ctx.toast.clear()
    ctx.suspendRenderer()

    await openExternalDiffViewer(oldContent, newContent, filename, viewer)

    // Resume the TUI
    ctx.resumeRenderer()
    ctx.render()
  } catch (err) {
    ctx.resumeRenderer()
    const msg = err instanceof Error ? err.message : "Unknown error"
    ctx.toast.show(`Error: ${msg}`, "error")
    ctx.render()
  }
}

/**
 * Checkout the PR branch and open the current file in $EDITOR (gc)
 * 
 * This command:
 * 1. Finds the local repo path using config mappings
 * 2. Runs `gh pr checkout` to switch to the PR branch
 * 3. Opens the actual file (not a temp copy) in the editor at the current line
 * 
 * Only available in PR mode when a local repo path is configured.
 */
export async function handleCheckoutAndEdit(ctx: ExternalToolsContext): Promise<void> {
  const { appMode, prInfo } = ctx.getState()
  // Only works in PR mode
  if (appMode !== "pr" || !prInfo) {
    ctx.toast.show("Checkout only available in PR mode", "info")
    ctx.render()
    return
  }

  const [filename, lineNumber] = getCurrentFile(ctx)

  if (!filename) {
    ctx.toast.show("No file selected", "info")
    ctx.render()
    return
  }

  // Find local repo path
  const config = loadConfig()
  const repoName = `${prInfo.owner}/${prInfo.repo}`
  const localPath = findLocalRepoPath(repoName, config)

  if (!localPath) {
    ctx.toast.show(`No local path configured for ${repoName}`, "error")
    ctx.render()
    return
  }

  ctx.toast.show(`Checking out PR #${prInfo.number}...`, "info")
  ctx.render()

  try {
    // Checkout the PR branch
    const checkoutResult = await checkoutPR(prInfo.number, repoName, localPath)

    if (!checkoutResult.success) {
      ctx.toast.show(checkoutResult.message, "error")
      ctx.render()
      return
    }

    // Build full file path
    const fullPath = join(localPath, filename)

    // Clear toast and suspend TUI
    ctx.toast.clear()
    await ctx.suspendRenderer()

    // Open the actual file (not a temp copy) in the editor
    // Use $EDITOR directly with the file path
    const editor = editorCommand()
    const args = lineNumber ? [...editorWords(editor), `+${lineNumber}`, fullPath] : [...editorWords(editor), fullPath]

    const proc = Bun.spawn(args, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })

    await proc.exited

    // Resume the TUI
    ctx.resumeRenderer()
    ctx.render()
  } catch (err) {
    ctx.resumeRenderer()
    const msg = err instanceof Error ? err.message : "Unknown error"
    ctx.toast.show(`Error: ${msg}`, "error")
    ctx.render()
  }
}
