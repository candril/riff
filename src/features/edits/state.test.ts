import { describe, expect, test } from "bun:test"
import { createEditsState } from "./state"
import type { Edit } from "./types"

const edit = (id: string, over: Partial<Edit> = {}): Edit => ({
  id,
  kind: "pending",
  path: "src/a.ts",
  base: "head",
  startLine: 3,
  endLine: 3,
  before: ["old"],
  after: ["new"],
  beforeHash: "h",
  capture: "c1",
  created: "2026-12-15T10:00:00.000Z",
  state: { kind: "pending" },
  ...over,
})

describe("edits state", () => {
  test("loads, counts pending, stale, failed and hand, and lists by file", async () => {
    const stored = [
      edit("b", { path: "src/b.ts" }),
      edit("stale", { base: "older" }),
      edit("failed", { startLine: 9, endLine: 9, state: { kind: "failed", reason: "x" } }),
      edit("hand", { kind: "hand", base: "change" }),
      edit("a", { startLine: 1, endLine: 1 }),
    ]
    const state = createEditsState(() => stored, () => "head")
    expect(state.list()).toEqual([])
    await state.load()
    expect(state.list().map((e) => e.id)).toEqual(["a", "hand", "stale", "failed", "b"])
    expect(state.byFile("src/b.ts").map((e) => e.id)).toEqual(["b"])
    expect(state.counts()).toEqual({ pending: 2, stale: 1, failed: 1, hand: 1, withOpencode: 0, verified: 0 })
    expect(state.stale().map((e) => e.id)).toEqual(["stale"])
    expect(state.failed().map((e) => e.id)).toEqual(["failed"])
    expect(state.snapshot().counts).toEqual(state.counts())
  })

  test("with no head known nothing is stale", async () => {
    const state = createEditsState(() => [edit("x", { base: "older" })])
    await state.load()
    expect(state.counts()).toEqual({ pending: 1, stale: 0, failed: 0, hand: 0, withOpencode: 0, verified: 0 })
  })

  test("upsert replaces by id, drop removes, reset empties", () => {
    const state = createEditsState()
    state.upsert([edit("a"), edit("b", { startLine: 5, endLine: 5 })])
    state.upsert([edit("a", { state: { kind: "failed", reason: "y" } })])
    expect(state.list().map((e) => [e.id, e.state.kind])).toEqual([["a", "failed"], ["b", "pending"]])
    state.drop(["a"])
    expect(state.list().map((e) => e.id)).toEqual(["b"])
    state.reset()
    expect(state.list()).toEqual([])
  })
})
