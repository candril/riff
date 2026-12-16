import { describe, expect, test } from "bun:test"
import { editsPart, headerModel } from "./header-model"
import { theme } from "../theme"
import type { EditCounts } from "../features/edits/state"

const counts = (patch: Partial<EditCounts> = {}): EditCounts => ({
  pending: 0,
  stale: 0,
  failed: 0,
  hand: 0,
  withOpencode: 0,
  verified: 0,
  ...patch,
})

const text = (parts: { content: string }[] | null) => parts?.map((part) => part.content).join("") ?? null

describe("the edit counter (spec 122)", () => {
  test("is absent without edits", () => {
    expect(editsPart(null)).toBeNull()
    expect(editsPart(counts())).toBeNull()
  })

  test("counts pending edits in peach", () => {
    const part = editsPart(counts({ pending: 3 }))
    expect(text(part)).toBe("✎ 3")
    expect(part![0]!.fg).toBe(theme.peach)
  })

  test("counts a stale edit among them, and says how many are stale", () => {
    expect(text(editsPart(counts({ pending: 2, stale: 1 })))).toBe("✎ 3 · 1 stale")
  })

  test("counts the ones that do not apply after a ✗", () => {
    expect(text(editsPart(counts({ pending: 3, failed: 1 })))).toBe("✎ 3 · 1 ✗")
  })

  test("shows when every edit failed", () => {
    expect(text(editsPart(counts({ failed: 2 })))).toBe("✎ 0 · 2 ✗")
  })

  test("counts the edits with opencode among them, in teal, and hand edits it verified after a ✓", () => {
    const part = editsPart(counts({ pending: 1, withOpencode: 2 }))
    expect(text(part)).toBe("✎ 3 · 2 with opencode")
    expect(part![1]!.fg).toBe(theme.teal)
    expect(text(editsPart(counts({ hand: 1, withOpencode: 1, verified: 2 })))).toBe("✎ 4 · 1 with opencode · 2 ✓")
  })

  test("counts hand edits in local mode", () => {
    expect(text(editsPart(counts({ hand: 2 })))).toBe("✎ 2")
  })

  test("sits first on the header's right", () => {
    const model = headerModel({ edits: counts({ pending: 1 }), lastRefreshedAt: null })
    expect(text(model.right[0]!)).toBe("✎ 1")
  })
})
