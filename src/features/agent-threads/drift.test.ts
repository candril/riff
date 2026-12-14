import { test, expect, describe } from "bun:test"
import { anchorDrift, anchorFilesToRead, cachedSideLines, placeAgentThreads } from "./drift"
import type { FileContentCache } from "../file-content/state"
import { hashLine } from "../../utils/line-hash"
import { DRIFT_WINDOW } from "../../utils/line-drift"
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
