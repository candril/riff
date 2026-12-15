import type { EditHunk } from "../features/edits/types"

/**
 * The zero-context hunks that turn `a` into `b`, by Myers' O(ND) diff over
 * whole lines. Line numbers are `a`'s, 1-based: a hunk replaces
 * `a[startLine-1 .. endLine-1]`, and an insertion has `endLine === startLine - 1`
 * (it goes below line `endLine`, 0 for the top of the file).
 */
export function diffLines(a: readonly string[], b: readonly string[]): EditHunk[] {
  // Common head and tail cost nothing to strip and keep the search small for the usual one-hunk edit.
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const ai = a.slice(head, a.length - tail)
  const bi = b.slice(head, b.length - tail)

  const keep = commonPairs(ai, bi)
  const hunks: EditHunk[] = []
  let x = 0
  let y = 0
  for (const [kx, ky] of [...keep, [ai.length, bi.length] as const]) {
    if (kx > x || ky > y) {
      hunks.push({
        startLine: head + x + 1,
        endLine: head + kx,
        before: ai.slice(x, kx),
        after: bi.slice(y, ky),
      })
    }
    x = kx + 1
    y = ky + 1
  }
  return hunks
}

/** The index pairs `(x, y)` with `a[x] === b[y]` on one shortest edit script, in order. */
function commonPairs(a: readonly string[], b: readonly string[]): Array<readonly [number, number]> {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0) return []
  const max = n + m
  const offset = max
  const v = new Int32Array(2 * max + 2)
  const trace: Int32Array[] = []
  outer: for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) break outer
    }
  }

  const pairs: Array<readonly [number, number]> = []
  let x = n
  let y = m
  for (let d = trace.length - 1; d >= 0; d--) {
    const vd = trace[d]!
    const k = x - y
    const prevK = k === -d || (k !== d && vd[offset + k - 1]! < vd[offset + k + 1]!) ? k + 1 : k - 1
    const prevX = d === 0 ? 0 : vd[offset + prevK]!
    const prevY = d === 0 ? 0 : prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
      pairs.push([x, y])
    }
    if (d === 0) break
    x = prevX
    y = prevY
  }
  return pairs.reverse()
}

/**
 * A file's text as lines. A final newline ends the last line rather than
 * starting an empty one, so a file and the same file saved by nvim (which
 * adds one) compare equal line by line.
 */
export function splitLines(text: string): string[] {
  if (text === "") return []
  const lines = text.split("\n")
  if (lines[lines.length - 1] === "") lines.pop()
  return lines
}
