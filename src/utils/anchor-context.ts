import { DRIFT_WINDOW } from "./line-drift"
import { hashLine } from "./line-hash"

/** How many lines above and below an anchored range are kept to find it again once its own lines change. */
export const ANCHOR_CONTEXT = 3

/**
 * The lines around an anchored range as they read when it was anchored,
 * each hashed as `hashLine` hashes the anchored line. Fewer than
 * ANCHOR_CONTEXT on a side means the range sat that close to the file's
 * edge, so the edge itself is part of the context.
 */
export interface AnchorContext {
  above: string[]
  below: string[]
}

/** The context of lines `startLine`..`line` in `lines`, the file the range was anchored on. */
export function anchorContextOf(lines: readonly string[], startLine: number, line: number): AnchorContext {
  return {
    above: lines.slice(Math.max(0, startLine - 1 - ANCHOR_CONTEXT), Math.max(0, startLine - 1)).map(hashLine),
    below: lines.slice(line, line + ANCHOR_CONTEXT).map(hashLine),
  }
}

/** One frontmatter value: `above|below`, each side's hashes comma-separated, so an empty side survives. */
export function formatAnchorContext(context: AnchorContext): string {
  return `${context.above.join(",")}|${context.below.join(",")}`
}

export function parseAnchorContext(value: string | undefined): AnchorContext | undefined {
  if (!value) return undefined
  const parts = value.split("|")
  if (parts.length !== 2) return undefined
  const side = (part: string) => (part ? part.split(",") : [])
  const above = side(parts[0]!)
  const below = side(parts[1]!)
  const valid = (hashes: string[]) => hashes.length <= ANCHOR_CONTEXT && hashes.every((hash) => /^[0-9a-f]+$/.test(hash))
  return valid(above) && valid(below) ? { above, below } : undefined
}

/** Where the region the range stood in reads now: from `startLine` to `endLine`, empty when `endLine < startLine`. */
export type ContextRegion = { startLine: number; endLine: number }

/**
 * The lines that stand between the range's context in `lines`, the file as
 * it reads now: what a diff from the anchored file to this one would show
 * replaced the range. Null when the context on either side is not found.
 *
 * A side's context counts as found by its longest run of lines still read
 * together, nearest to where it was first; a run that leaves out the lines
 * next to the range takes them into the region, since the change reached
 * them too. A side with fewer than ANCHOR_CONTEXT lines ends at the file's
 * edge, which holds where none of its lines are found.
 */
export function contextRegion(context: AnchorContext, startLine: number, line: number, lines: readonly string[]): ContextRegion | null {
  const hashes = lines.map(hashLine)
  const above = boundAbove(context.above, startLine, hashes)
  if (above === null) return null
  const below = boundBelow(context.below, line, above, hashes)
  if (below === null) return null
  return { startLine: above + 1, endLine: below - 1 }
}

/** Runs of `side` longest first, each as its start and end index in `side`. */
function runs(length: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (let size = length; size >= 1; size--) {
    for (let from = 0; from + size <= length; from++) out.push([from, from + size])
  }
  return out
}

/** Where `run` sits in `hashes` with its first hash at 1-based line `at`. */
function sitsAt(run: readonly string[], at: number, hashes: readonly string[]): boolean {
  return at >= 1 && at - 1 + run.length <= hashes.length && run.every((hash, i) => hashes[at - 1 + i] === hash)
}

/** The line just above the region as it reads now: 0 at the file's top, null when nothing above is found. */
function boundAbove(above: readonly string[], startLine: number, hashes: readonly string[]): number | null {
  for (const [from, to] of runs(above.length)) {
    const run = above.slice(from, to)
    // The run's last line, had nothing moved, sits this far above the range.
    const expected = startLine - (above.length - to) - 1
    const found = nearest(expected, (end) => sitsAt(run, end - run.length + 1, hashes))
    if (found !== null) return found
  }
  return above.length < ANCHOR_CONTEXT ? 0 : null
}

/** The line just below the region as it reads now, past `top`: one past the file's end at the bottom, null when nothing below is found. */
function boundBelow(below: readonly string[], line: number, top: number, hashes: readonly string[]): number | null {
  for (const [from, to] of runs(below.length)) {
    const run = below.slice(from, to)
    const expected = line + 1 + from
    const found = nearest(expected, (start) => start > top && sitsAt(run, start, hashes))
    if (found !== null) return found
  }
  return below.length < ANCHOR_CONTEXT ? hashes.length + 1 : null
}

function nearest(expected: number, matches: (at: number) => boolean): number | null {
  if (matches(expected)) return expected
  for (let offset = 1; offset <= DRIFT_WINDOW; offset++) {
    if (matches(expected - offset)) return expected - offset
    if (matches(expected + offset)) return expected + offset
  }
  return null
}
