import { expect, test } from "bun:test"
import type { FileContentCache } from "../file-content/state"
import { createStructuralDiffState } from "./state"

const OLD = "function f() {\n  return 1\n}\n"
const NEW = "function f() {\n  return 2\n}\n"
const contents: FileContentCache = { "f.ts": { oldContent: OLD, newContent: NEW, loading: false } }
const ANSWER = {
  language: "TypeScript",
  aligned: [[0, 0], [1, 1], [2, 2]] as Array<[number, number]>,
  chunks: [[{ lhs: { line_number: 1, changes: [{ start: 9, end: 10 }] }, rhs: { line_number: 1, changes: [{ start: 9, end: 10 }] } }]],
}

function setup(enabled: boolean) {
  let asked = 0
  let landed = 0
  const state = createStructuralDiffState({
    enabled,
    onLanded: () => landed++,
    run: async () => {
      asked++
      return ANSWER
    },
  })
  return { state, asked: () => asked, landed: () => landed }
}

test("off, nothing is asked and no file is structural", async () => {
  const s = setup(false)
  expect(s.state.filesFor(contents).size).toBe(0)
  expect(s.state.stale(contents)).toBe(false)
  await Bun.sleep(0)
  expect(s.asked()).toBe(0)
})

test("on, a file is asked about once and its answer lands in the next build", async () => {
  const s = setup(true)
  expect(s.state.filesFor(contents).size).toBe(0)
  await Bun.sleep(0)
  expect([s.asked(), s.landed(), s.state.stale(contents)]).toEqual([1, 1, true])
  expect(s.state.filesFor(contents).has("f.ts")).toBe(true)
  expect(s.state.stale(contents)).toBe(false)
  expect(s.asked()).toBe(1)
})

test("toggling off and back keeps the answer without asking again", async () => {
  const s = setup(true)
  s.state.filesFor(contents)
  await Bun.sleep(0)
  expect(s.state.toggle()).toBe(false)
  expect(s.state.filesFor(contents).size).toBe(0)
  expect(s.state.toggle()).toBe(true)
  expect(s.state.filesFor(contents).has("f.ts")).toBe(true)
  expect(s.asked()).toBe(1)
})
