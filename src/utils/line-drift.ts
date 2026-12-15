import { hashLine, hashLines } from "./line-hash"

/** How far from its old line an anchor is looked for before it is called lost. */
export const DRIFT_WINDOW = 50

/**
 * Where the line hashed as `hash` now sits, searching outwards from `line`
 * (spec 086): the line itself when it still matches, else the nearest match
 * within DRIFT_WINDOW, else null.
 */
export function findAnchoredLine(line: number, hash: string, lines: string[]): number | null {
  const here = lines[line - 1]
  if (here !== undefined && hashLine(here) === hash) return line

  // Outwards from where it was, so the nearest match wins when a line
  // repeats — which in code it very often does.
  for (let offset = 1; offset <= DRIFT_WINDOW; offset++) {
    for (const candidate of [line - offset, line + offset]) {
      const text = lines[candidate - 1]
      if (text !== undefined && hashLine(text) === hash) return candidate
    }
  }
  return null
}

/**
 * `findAnchoredLine` for a block of `count` lines hashed together with
 * `hashLines`: the first line of the block as it reads now, at `line` when
 * it still matches, else the nearest start within DRIFT_WINDOW, else null.
 */
export function findAnchoredBlock(line: number, hash: string, count: number, lines: readonly string[]): number | null {
  const matchesAt = (start: number) => start >= 1 && start + count - 1 <= lines.length && hashLines(lines.slice(start - 1, start - 1 + count)) === hash
  if (matchesAt(line)) return line
  for (let offset = 1; offset <= DRIFT_WINDOW; offset++) {
    for (const candidate of [line - offset, line + offset]) {
      if (matchesAt(candidate)) return candidate
    }
  }
  return null
}
