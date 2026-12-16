import { afterEach, describe, expect, test } from "bun:test"
import { ghostEditsOf } from "../diff-rows/ghost-rows"
import { GHOST_BG } from "../diff-rows/line-colors"
import type { Edit } from "../features/edits/types"
import { EDIT_DIFF, handEdit, pendingEdit } from "../testing/edits"
import { bgAt, fgAt, ints } from "../testing/frame"
import { mountSplit } from "../testing/split-frame"
import { mountUnified } from "../testing/unified-frame"
import { theme } from "../theme"
import { createComment, type Comment } from "../types"

/*
 * Spec 122's edits in both diff views. EDIT_DIFF's new file reads
 * a = 1, b = 3, c = 4, d = 5; unified draws the header, line 1, the
 * removal and addition of line 2, then lines 3 and 4.
 */

const REPLACE = pendingEdit("replace", "src/a.ts", 3, ["const c = 4"], ["const c = 40", "const cc = 41"])
const INSERT = pendingEdit("insert", "src/a.ts", 2, [], ["// note"], { endLine: 1 })
const DELETE = pendingEdit("delete", "src/a.ts", 4, ["const d = 5"], [])

let mounted: { dispose(): Promise<void> } | null = null
afterEach(async () => {
  await mounted?.dispose()
  mounted = null
})

async function unified(edits: readonly Edit[], comments: Comment[] = []) {
  const view = await mountUnified({
    raw: EDIT_DIFF,
    edits,
    comments,
    mappingOptions: { ghostEdits: ghostEditsOf(edits) },
    height: 10,
  })
  mounted = view
  return { view, rows: (await view.frame()).split("\n") }
}

async function split(edits: readonly Edit[]) {
  const view = await mountSplit({ raw: EDIT_DIFF, edits, mappingOptions: { ghostEdits: ghostEditsOf(edits) }, height: 10 })
  mounted = view
  return { view, rows: (await view.frame()).split("\n") }
}

describe("unified", () => {
  test("a replacement signs its line and draws its new lines below it, without numbers", async () => {
    const { rows } = await unified([REPLACE])
    expect(rows.slice(4, 8)).toEqual([
      "✎   3 const c = 4",
      "✎     const c = 40",
      "✎     const cc = 41",
      "    4 const d = 5",
    ])
  })

  test("the sign is peach, and a ghost row is dimmed text on its own tint", async () => {
    const { view } = await unified([REPLACE])
    const spans = view.setup.captureSpans()
    expect(fgAt(spans, 0, 4)).toEqual(ints(theme.peach))
    expect(fgAt(spans, 0, 5)).toEqual(ints(theme.peach))
    expect(bgAt(spans, 10, 5)).toEqual(ints(GHOST_BG))
    expect(fgAt(spans, 6, 5)).toEqual(ints(theme.overlay1))
    // The replaced line itself is the file's, drawn as context.
    expect(fgAt(spans, 6, 4)).toEqual(ints(theme.text))
  })

  test("an edit with opencode keeps its sign in teal, its line and ghost rows alike; one it verified is green", async () => {
    const handed = { ...REPLACE, opencode: { thread: "t1" } }
    const { view, rows } = await unified([handed])
    expect(rows.slice(4, 7)).toEqual(["✎   3 const c = 4", "✎     const c = 40", "✎     const cc = 41"])
    const spans = view.setup.captureSpans()
    expect(fgAt(spans, 0, 4)).toEqual(ints(theme.teal))
    expect(fgAt(spans, 0, 5)).toEqual(ints(theme.teal))
    await mounted!.dispose()
    const verified = handEdit("hand", "src/a.ts", 3, ["const c = 3"], ["const c = 4"], { opencode: { thread: "t1", verified: true } })
    const green = await unified([verified])
    expect(green.rows[4]).toBe("✎   3 const c = 4")
    expect(fgAt(green.view.setup.captureSpans(), 0, 4)).toEqual(ints(theme.green))
  })

  test("an insertion is ghost rows below the line it follows, and marks no line of the file", async () => {
    const { rows } = await unified([INSERT])
    expect(rows.slice(1, 4)).toEqual(["    1 const a = 1", "✎     // note", "    2 const b = 2"])
    expect(rows.filter((row) => row.startsWith("✎"))).toHaveLength(1)
  })

  test("a deletion only marks its lines", async () => {
    const { rows } = await unified([DELETE])
    expect(rows.slice(5, 7)).toEqual(["✎   4 const d = 5", "      ▸ rest of the file  ↵"])
  })

  test("a comment's sign wins over the edit's; the ghost rows still show", async () => {
    const { rows } = await unified([REPLACE], [createComment("src/a.ts", 3, "why", "RIGHT")])
    expect(rows.slice(4, 7)).toEqual(["●   3 const c = 4", "✎     const c = 40", "✎     const cc = 41"])
  })

  test("a hand edit signs the lines it wrote, and draws no ghost rows: they are in the file", async () => {
    const { rows } = await unified([handEdit("hand", "src/a.ts", 3, ["const c = 3"], ["const c = 4"])])
    expect(rows.slice(4, 6)).toEqual(["✎   3 const c = 4", "    4 const d = 5"])
  })
})

describe("split", () => {
  test("ghost rows sit in the new half with filler in the old", async () => {
    const { rows } = await split([REPLACE])
    expect(rows[3]!.slice(0, 20).trimEnd()).toBe("    3 const c = 4")
    expect(rows[3]!.slice(60)).toBe("✎   3 const c = 4")
    expect(rows[4]!.slice(0, 60).trim()).toBe("")
    expect(rows[4]!.slice(60)).toBe("✎     const c = 40")
    expect(rows[5]!.slice(60)).toBe("✎     const cc = 41")
    expect(rows[6]!.slice(60)).toBe("    4 const d = 5")
  })

  test("the old half beside a ghost row is filler, the new half its tint", async () => {
    const { view } = await split([REPLACE])
    const spans = view.setup.captureSpans()
    expect(bgAt(spans, 10, 4)).toEqual(ints(theme.mantle))
    expect(bgAt(spans, 70, 4)).toEqual(ints(GHOST_BG))
    expect(fgAt(spans, 60, 4)).toEqual(ints(theme.peach))
  })

  test("an insertion's rows face filler below the line they follow", async () => {
    const { rows } = await split([INSERT])
    expect(rows[1]).toContain("1 const a = 1")
    expect(rows[2]!.slice(0, 60).trim()).toBe("")
    expect(rows[2]!.slice(60)).toBe("✎     // note")
  })

  test("a deletion marks its line in the new half only", async () => {
    const { rows } = await split([DELETE])
    expect(rows[4]!.slice(0, 60).trimEnd()).toBe("    4 const d = 5")
    expect(rows[4]!.slice(60)).toBe("✎   4 const d = 5")
  })
})
