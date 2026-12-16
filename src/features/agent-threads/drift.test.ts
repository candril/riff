import { test, expect, describe } from "bun:test"
import { anchorDrift, anchorFilesToRead, cachedSideLines, placeAgentThreads } from "./drift"
import type { FileContentCache } from "../file-content/state"
import { hashLine } from "../../utils/line-hash"
import { DRIFT_WINDOW } from "../../utils/line-drift"
import { anchorContextOf } from "../../utils/anchor-context"
import type { AgentThread, AgentThreadAnchor } from "./types"

const anchor = (over: Partial<AgentThreadAnchor> = {}): AgentThreadAnchor => ({
  filename: "src/a.ts",
  line: 3,
  side: "RIGHT",
  anchorHash: hashLine("three"),
  ...over,
})

const lines = ["one", "two", "three", "four", "five"]

describe("anchorDrift", () => {
  test("a line still where it was is here", () => {
    expect(anchorDrift(anchor(), lines)).toEqual({ kind: "here" })
  })

  test("lines inserted above move it down", () => {
    expect(anchorDrift(anchor(), ["a", "b", ...lines])).toEqual({ kind: "moved", line: 5 })
  })

  test("lines removed above move it up", () => {
    expect(anchorDrift(anchor(), ["two", "three", "four"])).toEqual({ kind: "moved", line: 2 })
  })

  test("of two matches the nearer wins", () => {
    const repeated = ["three", "x", "y", "z", "q", "three"]
    expect(anchorDrift(anchor({ line: 4 }), repeated)).toEqual({ kind: "moved", line: 6 })
    expect(anchorDrift(anchor({ line: 3 }), repeated)).toEqual({ kind: "moved", line: 1 })
  })

  test("a match beyond the window is lost", () => {
    const far = [...Array.from({ length: DRIFT_WINDOW + 3 }, (_, i) => `filler ${i}`), "three"]
    expect(anchorDrift(anchor(), far)).toEqual({ kind: "lost" })
  })

  test("a match at the window's edge is still found", () => {
    const edge = [...Array.from({ length: DRIFT_WINDOW + 2 }, (_, i) => `filler ${i}`), "three"]
    expect(anchorDrift(anchor(), edge)).toEqual({ kind: "moved", line: 3 + DRIFT_WINDOW })
  })

  test("a line that is gone is lost", () => {
    expect(anchorDrift(anchor(), ["one", "two", "four"])).toEqual({ kind: "lost" })
  })

  test("a file gone on the anchor's side is lost", () => {
    expect(anchorDrift(anchor(), null)).toEqual({ kind: "lost" })
  })

  test("a range moves as a block, its start keeping its distance", () => {
    const ranged = anchor({ startLine: 1, line: 3 })
    expect(anchorDrift(ranged, ["new", "new", ...lines])).toEqual({ kind: "moved", line: 5, startLine: 3 })
    expect(anchorDrift(ranged, lines)).toEqual({ kind: "here" })
  })

  test("a range pushed above the file's top starts at line 1", () => {
    expect(anchorDrift(anchor({ startLine: 1, line: 3 }), ["three"])).toEqual({
      kind: "moved",
      line: 1,
      startLine: 1,
    })
  })

  test("an anchor with no hash is not judged", () => {
    expect(anchorDrift(anchor({ anchorHash: undefined }), lines)).toEqual({ kind: "unchecked" })
    expect(anchorDrift(anchor({ anchorHash: undefined }), null)).toEqual({ kind: "unchecked" })
  })

  test("a LEFT anchor is looked for in the lines it is given, the base's", () => {
    const base = ["zero", ...lines]
    expect(anchorDrift(anchor({ side: "LEFT" }), base)).toEqual({ kind: "moved", line: 4 })
  })

  test("reindenting does not move it", () => {
    expect(anchorDrift(anchor(), ["one", "two", "    three"])).toEqual({ kind: "here" })
  })
})

describe("anchorDrift with the lines around it", () => {
  const file = ["import x", "", "function largest(xs) {", "  let best = 0", "  for (const x of xs) best = Math.max(best, x)", "  return best", "}", "", "export {}"]
  // On `return best`, as a thread started there with A would be.
  const onReturn = (over: Partial<AgentThreadAnchor> = {}) =>
    anchor({ line: 6, anchorHash: hashLine("  return best"), anchorContext: anchorContextOf(file, 6, 6), ...over })

  test("a line changed in place follows the change", () => {
    const fixed = file.map((line) => (line === "  return best" ? "  return max" : line))
    expect(anchorDrift(onReturn(), fixed)).toEqual({ kind: "changed", line: 6 })
  })

  test("a line replaced by several follows all of them", () => {
    const fixed = [...file.slice(0, 5), "  if (xs.length === 0) return null", "  return best + 0", ...file.slice(6)]
    expect(anchorDrift(onReturn(), fixed)).toEqual({ kind: "changed", line: 7, startLine: 6 })
  })

  test("a change that moves it as well is followed to where it went", () => {
    const fixed = ["// header", "// more", ...file.slice(0, 5), "  return max", ...file.slice(6)]
    expect(anchorDrift(onReturn(), fixed)).toEqual({ kind: "changed", line: 8 })
  })

  test("a change that reaches the line above takes it into the thread's lines", () => {
    const fixed = [...file.slice(0, 4), "  for (const x of xs) best = x > best ? x : best", "  return max", ...file.slice(6)]
    expect(anchorDrift(onReturn(), fixed)).toEqual({ kind: "changed", line: 6, startLine: 5 })
  })

  test("a range whose lines changed follows the lines that replaced it", () => {
    const ranged = onReturn({ startLine: 4, anchorContext: anchorContextOf(file, 4, 6) })
    const fixed = [...file.slice(0, 3), "  return Math.max(0, ...xs)", ...file.slice(6)]
    expect(anchorDrift(ranged, fixed)).toEqual({ kind: "changed", line: 4 })
  })

  test("a line deleted with nothing in its place is lost", () => {
    const deleted = file.filter((line) => line !== "  return best")
    expect(anchorDrift(onReturn(), deleted)).toEqual({ kind: "lost" })
  })

  test("a moved line is still moved, and one left alone still here", () => {
    expect(anchorDrift(onReturn(), ["// a", "// b", ...file])).toEqual({ kind: "moved", line: 8 })
    expect(anchorDrift(onReturn(), file)).toEqual({ kind: "here" })
  })

  test("a line changed beside an unchanged copy of it follows the change, not the copy", () => {
    const twice = [...file, "function other(xs) {", "  return best", "}"]
    const anchored = onReturn({ anchorContext: anchorContextOf(twice, 6, 6) })
    const fixed = twice.map((line, i) => (i === 5 ? "  return max" : line))
    expect(anchorDrift(anchored, fixed)).toEqual({ kind: "changed", line: 6 })
  })

  test("the file's first and last lines follow their change, the file's edge being their context", () => {
    const first = anchor({ line: 1, anchorHash: hashLine("import x"), anchorContext: anchorContextOf(file, 1, 1) })
    expect(anchorDrift(first, ["import y", ...file.slice(1)])).toEqual({ kind: "changed", line: 1 })
    const last = anchor({ line: 9, anchorHash: hashLine("export {}"), anchorContext: anchorContextOf(file, 9, 9) })
    expect(anchorDrift(last, [...file.slice(0, 8), "export { largest }"])).toEqual({ kind: "changed", line: 9 })
  })

  test("where the lines around it are gone too, the line alone is looked for, as without them", () => {
    const rewritten = ["something else", "entirely", "  return best"]
    expect(anchorDrift(onReturn({ line: 3 }), rewritten)).toEqual({ kind: "here" })
    expect(anchorDrift(onReturn(), ["nothing", "here"])).toEqual({ kind: "lost" })
  })
})

describe("placeAgentThreads", () => {
  const thread = (id: string, over: Partial<AgentThreadAnchor> = {}): AgentThread => ({
    id,
    anchor: anchor(over),
    resolved: false,
    state: "idle",
    summary: null,
    messages: [],
  })
  const cache = (newContent: string | null, oldContent: string | null): FileContentCache => ({
    "src/a.ts": { newContent, oldContent, loading: false },
  })

  test("a moved thread is drawn at its new line, the line it was stored on kept beside it", () => {
    const [placed] = placeAgentThreads([thread("t", { startLine: 2 })], cachedSideLines(cache(["x", ...lines].join("\n"), null)))
    expect(placed!.anchor).toMatchObject({ line: 4, startLine: 3 })
    expect(placed!.placement).toEqual({ kind: "moved", fromLine: 3, fromStartLine: 2 })
  })

  test("a changed thread is drawn on the lines that replaced its own, the line it was stored on kept beside it", () => {
    const anchored = thread("t", { anchorContext: anchorContextOf(lines, 3, 3) })
    const [placed] = placeAgentThreads([anchored], cachedSideLines(cache(["one", "two", "3a", "3b", "four", "five"].join("\n"), null)))
    expect(placed!.anchor).toMatchObject({ line: 4, startLine: 3 })
    expect(placed!.placement).toEqual({ kind: "changed", fromLine: 3 })
  })

  test("a lost thread keeps its stored anchor and is marked", () => {
    const [placed] = placeAgentThreads([thread("t")], cachedSideLines(cache("one\ntwo", null)))
    expect(placed!.anchor).toMatchObject({ line: 3 })
    expect(placed!.placement).toEqual({ kind: "lost" })
  })

  test("a LEFT anchor is looked for in the base, not the head", () => {
    const head = ["a", "b", "c"].join("\n")
    const base = ["zero", ...lines].join("\n")
    const [placed] = placeAgentThreads([thread("t", { side: "LEFT" })], cachedSideLines(cache(head, base)))
    expect(placed!.anchor).toMatchObject({ line: 4, side: "LEFT" })
  })

  test("a LEFT anchor on a file the PR adds is lost", () => {
    const [placed] = placeAgentThreads([thread("t", { side: "LEFT" })], cachedSideLines(cache(lines.join("\n"), null)))
    expect(placed!.placement).toEqual({ kind: "lost" })
  })

  test("nothing read, still loading or failed to read leaves the threads as stored", () => {
    const threads = [thread("t")]
    expect(placeAgentThreads(threads, cachedSideLines({}))).toBe(threads)
    expect(placeAgentThreads(threads, cachedSideLines({ "src/a.ts": { newContent: null, oldContent: null, loading: true } }))).toBe(threads)
    expect(placeAgentThreads(threads, cachedSideLines({ "src/a.ts": { newContent: null, oldContent: null, loading: false, error: "502" } }))).toBe(threads)
  })

  test("only hashed line anchors ask for their file, each once and only until it is read", () => {
    const threads = [thread("a"), thread("b"), thread("c", { anchorHash: undefined, filename: "src/c.ts" }), { ...thread("d"), anchor: null }]
    expect(anchorFilesToRead(threads, () => false)).toEqual(["src/a.ts"])
    expect(anchorFilesToRead(threads, () => true)).toEqual([])
  })
})
