/**
 * `riff edits list [--json] [--pr <pr>]`: the review's edits made from riff
 * (spec 122), so the opencode session can read pending edits the way it
 * reads threads. Read-only: an edit is applied, re-made or dropped in riff.
 *
 * `<pr>` is spelled as `riff threads` takes it; without it, the checkout's
 * review, as there.
 */

import type { Edit } from "../features/edits/types"
import { loadEdits } from "../storage/edits"
import { bookmarkSource, currentReviewSource, keyPrReviewSource, prSource } from "./threads"

export const EDITS_USAGE = "usage: riff edits list [--json] [--pr <pr|owner/repo@bookmark>]"

export interface EditsCliDeps {
  /** The storage source of the checkout's review, its key registered; throws when riff can name none. */
  currentSource: () => Promise<string>
  keySource: (source: string) => Promise<unknown>
  load: (source: string) => Promise<Edit[]>
  out: (line: string) => void
  error: (line: string) => void
}

const liveDeps: EditsCliDeps = {
  currentSource: currentReviewSource,
  keySource: keyPrReviewSource,
  load: (source) => loadEdits(source),
  out: (line) => console.log(line),
  error: (line) => console.error(line),
}

const SHORT_ID = 8

function lines(edit: Edit): string {
  if (edit.endLine < edit.startLine) return `${edit.path}:${edit.endLine}+`
  return edit.endLine === edit.startLine ? `${edit.path}:${edit.startLine}` : `${edit.path}:${edit.startLine}-${edit.endLine}`
}

/** What opencode has of the edit (spec 122, Handed to opencode): `verified` once a hand edit's thread ended ✅. */
function opencodeState(edit: Edit): "with-opencode" | "verified" | null {
  if (!edit.opencode) return null
  return edit.opencode.verified ? "verified" : "with-opencode"
}

/**
 * `id  path:lines  [kind or failed: why]  -N +M` — an insertion reads `path:L+`, below line L;
 * an edit with opencode reads `[pending, with opencode 3f9c2a1e]`.
 */
export function editListLine(edit: Edit): string {
  const own = edit.state.kind === "failed" ? `failed: ${edit.state.reason}` : edit.kind
  const opencode = opencodeState(edit)
  const state = opencode ? `${own}, ${opencode.replace("-", " ")} ${edit.opencode!.thread.slice(0, SHORT_ID)}` : own
  return `${edit.id.slice(0, SHORT_ID)}  ${lines(edit)}  [${state}]  -${edit.before.length} +${edit.after.length}`
}

export function editJson(edit: Edit) {
  return {
    id: edit.id,
    kind: edit.kind,
    path: edit.path,
    base: edit.base,
    startLine: edit.startLine,
    endLine: edit.endLine,
    before: edit.before,
    after: edit.after,
    state: edit.state.kind,
    ...(edit.state.kind === "failed" ? { reason: edit.state.reason } : {}),
    // The agent thread it was handed to, and how far opencode got: with-opencode, or verified (a hand edit tested green).
    opencode: edit.opencode ? { thread: edit.opencode.thread, state: opencodeState(edit) } : null,
    capture: edit.capture,
    created: edit.created,
  }
}

/** 0 done, 1 the review could not be named, 2 bad arguments. */
export async function runEditsCli(argv: string[], overrides: Partial<EditsCliDeps> = {}): Promise<number> {
  const deps = { ...liveDeps, ...overrides }
  const words: string[] = []
  let json = false
  let pr: string | undefined
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--json") json = true
    else if (arg === "--pr") {
      pr = argv[++i]
      if (pr === undefined) return usage(deps, "--pr needs a PR link or owner/repo#N")
    } else if (arg.startsWith("--pr=")) pr = arg.slice("--pr=".length)
    else words.push(arg)
  }
  if (words[0] !== "list") return usage(deps, words[0] ? `unknown command ${words[0]}` : "missing command")
  if (words.length > 1) return usage(deps, `list takes no arguments: ${words.slice(1).join(" ")}`)

  let source: string
  const keyed = pr !== undefined ? bookmarkSource(pr) : null
  if (keyed) source = keyed
  else if (pr !== undefined) {
    const fromFlag = prSource(pr)
    if (!fromFlag) return usage(deps, `not a PR link, owner/repo#N or owner/repo@bookmark: ${pr}`)
    source = fromFlag
    await deps.keySource(source).catch(() => {})
  } else {
    try {
      source = await deps.currentSource()
    } catch (error) {
      deps.error(`riff edits: ${error instanceof Error ? error.message : error}; pass --pr <pr>`)
      return 1
    }
  }

  const edits = await deps.load(source)
  if (json) deps.out(JSON.stringify(edits.map(editJson), null, 2))
  else if (edits.length === 0) deps.out(`No edits on ${source}`)
  else for (const edit of edits) deps.out(editListLine(edit))
  return 0
}

function usage(deps: EditsCliDeps, why: string): number {
  deps.error(`riff edits: ${why}`)
  deps.error(EDITS_USAGE)
  return 2
}
