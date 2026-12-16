import type { SyncItem } from "./sync-items"
import type { Edit } from "../features/edits/types"
import type { ApplyStatus, SyncFocus } from "../features/sync-preview/state"

export type SyncLineTone = "added" | "removed" | "plain" | "muted" | "failed"

export interface SyncLine {
  sign?: "+" | "-"
  text: string
  tone: SyncLineTone
}

export interface SyncCard {
  location: string
  /** The author a reply answers; only replies carry it. */
  replyTo?: string
  lines: SyncLine[]
}

export interface SyncSection {
  title: string
  cards: SyncCard[]
  /** Set only while both comments and edits are listed: the part Enter sends. */
  focused?: boolean
}

export type SyncStatus = { kind: "none" } | { kind: "loading" } | ({ kind: "apply" } & ApplyStatus)

export interface SyncPreviewModel {
  /** New comments, edited comments, replies and code edits, each left out when it has nothing in it. */
  sections: SyncSection[]
  footer: {
    status: SyncStatus
    /** Null when there is nothing to send, so there is nothing to press. */
    button: string | null
    /** Greyed out while a sync or an apply runs. */
    busy?: boolean
    /** Set while Tab has another section to go to. */
    hint?: string
  }
}

export interface SyncPreviewOptions {
  loading: boolean
  /** Pending code edits (spec 122); hand edits are a local review's and never listed. */
  edits?: readonly Edit[]
  /** Pending edits whose replaced lines are gone from the loaded head (drift): listed as not applying. */
  lost?: ReadonlySet<string>
  focus?: SyncFocus
  applying?: boolean
  status?: ApplyStatus | null
}

/** The panel's inner width: 80 less two cells of padding each side. */
const INNER = 76
/** A hunk shows this many of its lines; the rest are counted. */
const HUNK_LINES = 8

function truncate(text: string, maxLen: number): string {
  const singleLine = text.replace(/\n/g, " ").trim()
  if (singleLine.length <= maxLen) return singleLine
  return singleLine.slice(0, maxLen - 1) + "…"
}

function firstLine(text: string, maxLen: number = 60): string {
  const line = text.split("\n")[0] || ""
  return truncate(line, maxLen)
}

/** A code line as it reads, cut to the card's width, keeping its indent. */
function codeLine(text: string, maxLen: number = 70): string {
  const flat = text.replace(/\t/g, "  ").trimEnd()
  return flat.length <= maxLen ? flat : flat.slice(0, maxLen - 1) + "…"
}

const location = (item: SyncItem) => `${item.comment.filename}:${item.comment.line}`

function newCard(item: SyncItem): SyncCard {
  return { location: location(item), lines: [{ sign: "+", text: firstLine(item.comment.body), tone: "added" }] }
}

function editCard(item: SyncItem): SyncCard {
  return {
    location: location(item),
    lines: [
      { sign: "-", text: firstLine(item.comment.body), tone: "removed" },
      { sign: "+", text: firstLine(item.newBody || ""), tone: "added" },
    ],
  }
}

function replyCard(item: SyncItem): SyncCard {
  return {
    location: location(item),
    replyTo: item.parent?.author || "unknown",
    lines: [{ text: firstLine(item.comment.body), tone: "plain" }],
  }
}

function section(title: string, items: SyncItem[], card: (item: SyncItem) => SyncCard): SyncSection[] {
  return items.length > 0 ? [{ title: `${title} (${items.length})`, cards: items.map(card) }] : []
}

const LOST = "does not apply: its lines are gone from the head"
const WITH_OPENCODE = "✎ with opencode"

function hunkLines(edit: Edit, lost: ReadonlySet<string>): SyncLine[] {
  const range = edit.before.length === 0 ? `below :${edit.endLine}` : edit.startLine === edit.endLine ? `:${edit.startLine}` : `:${edit.startLine}–${edit.endLine}`
  // opencode has it: whether it applies is its to find out, and the push it waits for moves the head under it.
  const failure = edit.opencode ? null : edit.state.kind === "failed" ? edit.state.reason : lost.has(edit.id) ? LOST : null
  const head: SyncLine =
    failure !== null
      ? { text: `${range}  ✗ ${failure}`, tone: "failed" }
      : { text: edit.opencode ? `${range}  ${WITH_OPENCODE}` : range, tone: "muted" }
  const diff: SyncLine[] = [
    ...edit.before.map((text): SyncLine => ({ sign: "-", text: codeLine(text), tone: "removed" })),
    ...edit.after.map((text): SyncLine => ({ sign: "+", text: codeLine(text), tone: "added" })),
  ]
  const shown = diff.length > HUNK_LINES ? [...diff.slice(0, HUNK_LINES - 1), { text: `… ${diff.length - HUNK_LINES + 1} more lines`, tone: "muted" as const }] : diff
  return [head, ...shown]
}

/** One card per file, its hunks in line order, each under its range. */
function editsSection(edits: readonly Edit[], lost: ReadonlySet<string>): SyncSection[] {
  const pending = edits.filter((edit) => edit.kind === "pending")
  if (pending.length === 0) return []
  const byPath = new Map<string, Edit[]>()
  for (const edit of pending) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit])
  const cards = [...byPath].map(([path, fileEdits]): SyncCard => ({
    location: path,
    lines: [...fileEdits].sort((a, b) => a.startLine - b.startLine).flatMap((edit) => hunkLines(edit, lost)),
  }))
  return [{ title: `Edits (${pending.length})`, cards }]
}

const NONE_LOST: ReadonlySet<string> = new Set()

/** What Tab, `o` and `v` would do, while there is room beside no status. */
function hintOf(both: boolean, handOff: boolean, handAll: boolean): { hint?: string } {
  const parts = [...(both ? ["tab comments / edits"] : []), ...(handOff ? ["o ✗ to opencode"] : []), ...(handAll ? ["v hand to opencode"] : [])]
  return parts.length > 0 ? { hint: parts.join(" · ") } : {}
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function syncPreviewModel(items: SyncItem[], options: SyncPreviewOptions): SyncPreviewModel {
  const { loading, applying = false, status = null } = options
  const commentSections = [
    ...section("New Comments", items.filter((i) => i.type === "new"), newCard),
    ...section("Edited Comments", items.filter((i) => i.type === "edit"), editCard),
    ...section("Replies", items.filter((i) => i.type === "reply"), replyCard),
  ]
  const lost = options.lost ?? NONE_LOST
  const edits = editsSection(options.edits ?? [], lost)
  // Those with opencode are listed, but neither Apply nor a hand-off takes them again.
  const pending = (options.edits ?? []).filter((edit) => edit.kind === "pending" && !edit.opencode)
  const editCount = pending.length
  const anyFailed = pending.some((edit) => edit.state.kind === "failed" || lost.has(edit.id))
  const both = commentSections.length > 0 && edits.length > 0
  const focus: SyncFocus = edits.length === 0 ? "comments" : commentSections.length === 0 ? "edits" : (options.focus ?? "comments")

  const mark = (list: SyncSection[], on: boolean) => (both ? list.map((s) => ({ ...s, focused: on })) : list)
  const button =
    focus === "edits"
      ? editCount > 0
        ? `Apply ${plural(editCount, "edit", "edits")}`
        : null
      : items.length > 0
        ? `Sync ${plural(items.length, "change", "changes")}`
        : null

  const room = INNER - (button ? button.length + 5 : 0)
  const footerStatus: SyncStatus = loading
    ? { kind: "loading" }
    : status
      ? { kind: "apply", tone: status.tone, text: truncate(status.text, room) }
      : { kind: "none" }

  return {
    sections: [...mark(commentSections, focus === "comments"), ...mark(edits, focus === "edits")],
    footer: {
      status: footerStatus,
      button,
      ...(loading || applying ? { busy: true } : {}),
      ...(footerStatus.kind === "none" ? hintOf(both, focus === "edits" && anyFailed, focus === "edits" && editCount > 0) : {}),
    },
  }
}
