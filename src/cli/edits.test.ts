import { describe, expect, test } from "bun:test"
import type { Edit } from "../features/edits/types"
import { runEditsCli, type EditsCliDeps } from "./edits"

const SOURCE = "gh:owner/repo#7"

const edit = (over: Partial<Edit> = {}): Edit => ({
  id: "7f3c0000-0000-4000-8000-000000000001",
  kind: "pending",
  path: "src/a.ts",
  base: "52b0fd1e",
  startLine: 41,
  endLine: 41,
  before: ["  if (a > b) {"],
  after: ["  if (a >= b) {"],
  beforeHash: "9a1e",
  capture: "2c81",
  created: "2026-12-15T10:24:43.000Z",
  state: { kind: "pending" },
  ...over,
})

function cli(edits: Edit[], overrides: Partial<EditsCliDeps> = {}) {
  const out: string[] = []
  const error: string[] = []
  const loaded: string[] = []
  const deps: Partial<EditsCliDeps> = {
    currentSource: async () => SOURCE,
    keySource: async () => null,
    load: async (source) => {
      loaded.push(source)
      return edits
    },
    out: (line) => out.push(line),
    error: (line) => error.push(line),
    ...overrides,
  }
  return { out, error, loaded, run: (...argv: string[]) => runEditsCli(argv, deps) }
}

describe("riff edits list", () => {
  test("--json gives each edit's lines, both sides and state, with a failed one's reason", async () => {
    const failed = edit({ id: "8a000000-0000-4000-8000-000000000002", startLine: 3, endLine: 4, before: ["x", "y"], after: [], state: { kind: "failed", reason: "lines not found" } })
    const { out, loaded, run } = cli([edit(), failed])
    expect(await run("list", "--json")).toBe(0)
    expect(loaded).toEqual([SOURCE])
    expect(JSON.parse(out.join("\n"))).toEqual([
      {
        id: "7f3c0000-0000-4000-8000-000000000001",
        kind: "pending",
        path: "src/a.ts",
        base: "52b0fd1e",
        startLine: 41,
        endLine: 41,
        before: ["  if (a > b) {"],
        after: ["  if (a >= b) {"],
        state: "pending",
        opencode: null,
        capture: "2c81",
        created: "2026-12-15T10:24:43.000Z",
      },
      expect.objectContaining({ id: failed.id, state: "failed", reason: "lines not found", after: [] }),
    ])
  })

  test("prints one line per edit, an insertion as below its line", async () => {
    const insertion = edit({ id: "9b000000-0000-4000-8000-000000000003", kind: "hand", startLine: 6, endLine: 5, before: [], after: ["new"] })
    const { out, run } = cli([edit(), insertion])
    expect(await run("list")).toBe(0)
    expect(out).toEqual(["7f3c0000  src/a.ts:41  [pending]  -1 +1", "9b000000  src/a.ts:5+  [hand]  -0 +1"])
  })

  test("an edit with opencode names its thread and how far opencode got, in JSON and in the list", async () => {
    const THREAD = "3f9c2a1e-7b04-4c1d-9e2a-5d8f6b3c0a17"
    const handed = edit({ opencode: { thread: THREAD } })
    const verified = edit({ id: "9b000000-0000-4000-8000-000000000003", kind: "hand", opencode: { thread: THREAD, verified: true } })
    const { out, run } = cli([handed, verified])
    expect(await run("list", "--json")).toBe(0)
    expect(JSON.parse(out.join("\n")).map((e: { opencode: unknown }) => e.opencode)).toEqual([
      { thread: THREAD, state: "with-opencode" },
      { thread: THREAD, state: "verified" },
    ])
    out.length = 0
    expect(await run("list")).toBe(0)
    expect(out).toEqual([
      "7f3c0000  src/a.ts:41  [pending, with opencode 3f9c2a1e]  -1 +1",
      "9b000000  src/a.ts:41  [hand, verified 3f9c2a1e]  -1 +1",
    ])
  })

  test("says when there are none, and reads --pr's review", async () => {
    const { out, loaded, run } = cli([])
    expect(await run("list", "--pr", "other/repo#3")).toBe(0)
    expect(loaded).toEqual(["gh:other/repo#3"])
    expect(out).toEqual(["No edits on gh:other/repo#3"])
  })

  test("anything but list is a usage error; no review is 1", async () => {
    const bad = cli([])
    expect(await bad.run("apply")).toBe(2)
    expect(bad.error[1]).toContain("usage: riff edits list")
    const none = cli([], { currentSource: async () => Promise.reject(new Error("no PR")) })
    expect(await none.run("list")).toBe(1)
    expect(none.error).toEqual(["riff edits: no PR; pass --pr <pr>"])
  })
})
