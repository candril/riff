/**
 * difftastic's alignment as hunks the line mapping already reads (spec 120).
 *
 * The mapping turns `@@` hunks into rows, dividers and expansion, and every
 * row keeps its file's line numbers on both sides. Written as hunks,
 * difftastic's rows go through that same path, so folding, expanding,
 * anchoring and search need nothing of their own.
 */

import { pairSpans, type WordSpan } from "../../vim-diff/word-diff"

interface DifftChange {
  start: number
  end: number
}

interface DifftSide {
  line_number: number
  changes: DifftChange[]
}

export interface DifftOutput {
  language: string
  aligned: Array<[number | null, number | null]>
  chunks: Array<Array<{ lhs?: DifftSide; rhs?: DifftSide }>>
}

export interface StructuralFile {
  /** Unified hunks, `@@` headers and all, with no file header. */
  diff: string
  /** 1-based file line → the columns of its changed tokens. */
  oldSpans: ReadonlyMap<number, WordSpan[]>
  newSpans: ReadonlyMap<number, WordSpan[]>
}

const CONTEXT = 3

/**
 * The output when difftastic understood the file, null otherwise. Its JSON is
 * unstable by its own account, so anything not in the expected shape is
 * read as "no answer" and the file keeps git's rows.
 */
export function readDifft(json: unknown): DifftOutput | null {
  if (!json || typeof json !== "object") return null
  const out = json as Record<string, unknown>
  // `Text` is the fallback for no parser and for a parse it gave up on, the
  // latter spelled `Text (6 C# parse errors, exceeded DFT_PARSE_ERROR_LIMIT)`:
  // it reports every token of a changed line, which git's rows already say better.
  if (typeof out.language !== "string" || out.language.startsWith("Text")) return null
  if (out.status !== "changed") return null
  if (!Array.isArray(out.aligned_lines) || !Array.isArray(out.chunks)) return null
  return {
    language: out.language,
    aligned: out.aligned_lines as DifftOutput["aligned"],
    chunks: out.chunks as DifftOutput["chunks"],
  }
}

type RowKind = "context" | "changed" | "deletion" | "addition"

export function structuralFile(oldText: string, newText: string, out: DifftOutput): StructuralFile | null {
  const oldLines = linesOf(oldText)
  const newLines = linesOf(newText)

  const oldSpans = new Map<number, WordSpan[]>()
  const newSpans = new Map<number, WordSpan[]>()
  for (const chunk of out.chunks) {
    for (const entry of chunk) {
      collect(entry.lhs, oldLines, oldSpans)
      collect(entry.rhs, newLines, newSpans)
    }
  }

  // The empty string after a final newline is a line to difftastic and not to git.
  const rows = out.aligned.filter(
    ([o, n]) => (o === null || o < oldLines.length) && (n === null || n < newLines.length) && (o !== null || n !== null),
  )
  const kinds: RowKind[] = rows.map(([o, n]) => {
    if (n === null) return "deletion"
    if (o === null) return "addition"
    if (!oldSpans.has(o + 1) && !newSpans.has(n + 1)) return "context"
    // A string or template literal is one token to difftastic: change one
    // word in it and every line of it is reported changed, the lines that
    // say exactly what they said before included. Those are unchanged.
    if (oldLines[o]!.trim() === newLines[n]!.trim()) {
      oldSpans.delete(o + 1)
      newSpans.delete(n + 1)
      return "context"
    }
    narrowWholeLine(oldLines[o]!, newLines[n]!, o + 1, n + 1, oldSpans, newSpans)
    return "changed"
  })

  const ranges = hunkRanges(kinds)
  if (ranges.length === 0) return null

  const body: string[] = []
  for (const [from, to] of ranges) {
    const before = rows.slice(0, from)
    const within = rows.slice(from, to + 1)
    const oldBefore = before.filter(([o]) => o !== null).length
    const newBefore = before.filter(([, n]) => n !== null).length
    const oldCount = within.filter(([o]) => o !== null).length
    const newCount = within.filter(([, n]) => n !== null).length
    body.push(`@@ -${oldCount ? oldBefore + 1 : oldBefore},${oldCount} +${newCount ? newBefore + 1 : newBefore},${newCount} @@`)

    for (let at = from; at <= to; at++) {
      const [o, n] = rows[at]!
      const kind = kinds[at]!
      // A row difftastic calls unchanged shows the new text: what differs is
      // only whitespace, and the new indentation is the one being reviewed.
      if (kind === "context") body.push(` ${newLines[n!]}`)
      if (kind === "deletion" || kind === "changed") body.push(`-${oldLines[o!]}`)
      if (kind === "addition" || kind === "changed") body.push(`+${newLines[n!]}`)
    }
  }

  return { diff: body.join("\n"), oldSpans, newSpans }
}

/**
 * Where difftastic marks all of both lines, the change sat inside one token
 * it does not look into — a string, a template literal, a comment. Its spans
 * then point at everything; riff's own word diff (spec 096) points at the
 * words, and is used instead where it finds them.
 */
function narrowWholeLine(
  oldLine: string,
  newLine: string,
  oldNumber: number,
  newNumber: number,
  oldSpans: Map<number, WordSpan[]>,
  newSpans: Map<number, WordSpan[]>,
): void {
  if (!coversAllText(oldSpans.get(oldNumber), oldLine) || !coversAllText(newSpans.get(newNumber), newLine)) return
  const words = pairSpans(oldLine, newLine)
  if (!words) return
  oldSpans.set(oldNumber, words.before)
  newSpans.set(newNumber, words.after)
}

export function coversAllText(spans: readonly WordSpan[] | undefined, line: string): boolean {
  if (!spans) return false
  for (let col = 0; col < line.length; col++) {
    if (/\s/.test(line[col]!)) continue
    if (!spans.some((span) => col >= span.startCol && col < span.endCol)) return false
  }
  return true
}

function linesOf(text: string): string[] {
  const lines = text.split("\n")
  if (text.endsWith("\n")) lines.pop()
  return lines
}

/** Row ranges, inclusive, of every non-context row and the context around it, merged where they touch. */
function hunkRanges(kinds: readonly RowKind[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  kinds.forEach((kind, at) => {
    if (kind === "context") return
    const from = Math.max(0, at - CONTEXT)
    const to = Math.min(kinds.length - 1, at + CONTEXT)
    const last = ranges[ranges.length - 1]
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else ranges.push([from, to])
  })
  return ranges
}

function collect(side: DifftSide | undefined, lines: readonly string[], into: Map<number, WordSpan[]>): void {
  if (!side || side.changes.length === 0) return
  const line = lines[side.line_number]
  if (line === undefined) return
  const spans = mergeAcrossSpace(
    side.changes
      .map((change) => ({ startCol: charIndex(line, change.start), endCol: charIndex(line, change.end) }))
      .sort((a, b) => a.startCol - b.startCol),
    line,
  )
  if (spans.length > 0) into.set(side.line_number + 1, spans)
}

/**
 * difftastic reports tokens, so `retries = 3` is three spans with the spaces
 * between them unpainted. Painted that way the change reads as confetti; one
 * span across the whitespace reads as the phrase it is.
 */
function mergeAcrossSpace(spans: WordSpan[], line: string): WordSpan[] {
  const merged: WordSpan[] = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && /^\s*$/.test(line.slice(last.endCol, span.startCol))) last.endCol = Math.max(last.endCol, span.endCol)
    else merged.push({ ...span })
  }
  return merged
}

/** difftastic counts UTF-8 bytes; a JS string counts UTF-16 units. */
function charIndex(line: string, byte: number): number {
  let bytes = 0
  let index = 0
  while (index < line.length && bytes < byte) {
    const code = line.codePointAt(index)!
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    index += code >= 0x10000 ? 2 : 1
  }
  return index
}

/** The lines on each side git's own hunks cover: the only lines GitHub can anchor a comment to (spec 048). */
export interface HunkCover {
  old: Array<[number, number]>
  new: Array<[number, number]>
}

export function hunkCover(diff: string): HunkCover {
  const cover: HunkCover = { old: [], new: [] }
  for (const match of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const oldStart = Number(match[1])
    const oldCount = match[2] === undefined ? 1 : Number(match[2])
    const newStart = Number(match[3])
    const newCount = match[4] === undefined ? 1 : Number(match[4])
    if (oldCount > 0) cover.old.push([oldStart, oldStart + oldCount - 1])
    if (newCount > 0) cover.new.push([newStart, newStart + newCount - 1])
  }
  return cover
}

export function covers(ranges: ReadonlyArray<[number, number]>, line: number | undefined): boolean {
  return line !== undefined && ranges.some(([from, to]) => line >= from && line <= to)
}
