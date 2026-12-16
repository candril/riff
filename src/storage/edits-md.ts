import type { Edit, EditKind } from "../features/edits/types"
import { parseFrontmatterBlock, serializeFrontmatter, type Frontmatter } from "./agent-threads-md"

/*
 * One edit per file: frontmatter, then the hunk as a ```diff block, `-` for
 * each replaced line and `+` for each written one (spec 122, Storage). The
 * fence is one backtick longer than any run in the hunk, so a hunk that
 * edits Markdown cannot close it early.
 */

const KINDS: readonly EditKind[] = ["pending", "hand"]

function fenceFor(lines: readonly string[]): string {
  const longest = Math.max(2, ...lines.map((line) => Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length))))
  return "`".repeat(longest + 1)
}

export function serializeEdit(edit: Edit): string {
  const meta: Frontmatter = new Map<string, string | Map<string, string>>([
    ["id", edit.id],
    ["kind", edit.kind],
    ["path", edit.path],
    ["base", edit.base],
    ["startLine", String(edit.startLine)],
    ["endLine", String(edit.endLine)],
    ["beforeHash", edit.beforeHash],
    ["capture", edit.capture],
    ["created", edit.created],
    ["state", edit.state.kind],
  ])
  if (edit.state.kind === "failed") meta.set("reason", edit.state.reason)
  if (edit.opencode) {
    meta.set("opencode", edit.opencode.thread)
    if (edit.opencode.verified) meta.set("verified", "true")
  }
  const lines = [...edit.before.map((line) => `-${line}`), ...edit.after.map((line) => `+${line}`)]
  const fence = fenceFor(lines)
  return serializeFrontmatter(meta, [`${fence}diff`, ...lines, fence].join("\n"))
}

/**
 * The edit as a unified ```diff block with its file and line numbers, for a
 * reader rather than the store: what opencode is handed (spec 122, P3).
 */
export function editDiffBlock(edit: Edit): string {
  const lines = [...edit.before.map((line) => `-${line}`), ...edit.after.map((line) => `+${line}`)]
  const fence = fenceFor(lines)
  // An insertion's old range is the line it goes below, as diff numbers it.
  const oldStart = edit.before.length === 0 ? edit.endLine : edit.startLine
  const newStart = edit.after.length === 0 ? edit.startLine - 1 : edit.startLine
  const header = `@@ -${oldStart},${edit.before.length} +${newStart},${edit.after.length} @@`
  return [`${fence}diff`, `--- a/${edit.path}`, `+++ b/${edit.path}`, header, ...lines, fence].join("\n")
}

const str = (meta: Frontmatter, key: string): string | undefined => {
  const value = meta.get(key)
  return typeof value === "string" ? value : undefined
}

function parseHunk(body: string): { before: string[]; after: string[] } | null {
  const lines = body.split("\n")
  const open = lines[0]?.match(/^(`{3,})diff\s*$/)
  if (!open) return null
  const fence = open[1]!
  const close = lines.indexOf(fence, 1)
  if (close < 0) return null
  const before: string[] = []
  const after: string[] = []
  for (const line of lines.slice(1, close)) {
    if (line.startsWith("-")) before.push(line.slice(1))
    else if (line.startsWith("+")) after.push(line.slice(1))
    else return null
  }
  return { before, after }
}

/** An edit file read back; null when any part of it is not an edit, never thrown. */
export function parseEdit(content: string): Edit | null {
  const parsed = parseFrontmatterBlock(content)
  if (!parsed) return null
  const { meta } = parsed
  const id = str(meta, "id")
  const kind = str(meta, "kind") as EditKind | undefined
  const path = str(meta, "path")
  const base = str(meta, "base")
  const beforeHash = str(meta, "beforeHash")
  const capture = str(meta, "capture")
  const created = str(meta, "created")
  const startLine = Number(str(meta, "startLine"))
  const endLine = Number(str(meta, "endLine"))
  if (!id || !kind || !KINDS.includes(kind) || !path || !base || !beforeHash || !capture || !created) return null
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine - 1) return null
  const hunk = parseHunk(parsed.body)
  if (!hunk || hunk.before.length !== endLine - startLine + 1) return null
  const reason = str(meta, "reason")
  const thread = str(meta, "opencode")
  return {
    ...(thread ? { opencode: { thread, ...(str(meta, "verified") === "true" ? { verified: true } : {}) } } : {}),
    id,
    kind,
    path,
    base,
    startLine,
    endLine,
    before: hunk.before,
    after: hunk.after,
    beforeHash,
    capture,
    created,
    state: str(meta, "state") === "failed" ? { kind: "failed", reason: reason ?? "" } : { kind: "pending" },
  }
}
