import { test, expect, describe } from "bun:test"
import { keymapHarness } from "../../testing/keymap-keys"
import { registerSyncPreviewKeys } from "./keys"
import { createSyncPreviewState } from "./state"

const SEQUENCES: Record<string, string> = {
  return: "\r",
  escape: "\x1b",
  "shift+return": "\x1b[13;2u",
  "ctrl+escape": "\x1b[27;5u",
  tab: "\t",
}

async function harness({ open = true, loading = false, both = false, focus = "comments" as "comments" | "edits", applying = false } = {}) {
  const syncPreview = createSyncPreviewState()
  if (open) syncPreview.show(focus)
  if (loading) syncPreview.startSync()
  if (applying) syncPreview.startApply()
  let syncs = 0
  let applies = 0
  let handOffs = 0
  let verifies = 0
  const { riffKeymap, leftKeys, press: pressSequence } = await keymapHarness()
  registerSyncPreviewKeys(riffKeymap, {
    syncPreview,
    render: () => {},
    onExecuteSync: () => {
      syncs++
    },
    onApplyEdits: () => {
      applies++
    },
    onHandToOpencode: () => {
      handOffs++
    },
    onVerifyWithOpencode: () => {
      verifies++
    },
    bothSections: () => both,
  })
  /** Whether the preview kept the key from the chain, and whether it prevented it. */
  const press = (name: string, rename?: string) => {
    const before = leftKeys.length
    const key = pressSequence(SEQUENCES[name] ?? name, rename)
    return { kept: leftKeys.length === before, prevented: key.defaultPrevented }
  }
  return { press, open: syncPreview.open, focus: syncPreview.focus, syncs: () => syncs, applies: () => applies, handOffs: () => handOffs, verifies: () => verifies }
}

describe("the sync preview's keys", () => {
  test("do nothing while it is closed", async () => {
    const h = await harness({ open: false })
    expect(h.press("return")).toEqual({ kept: false, prevented: false })
    expect(h.syncs()).toBe(0)
  })

  test("Enter syncs, whatever is held, and so does a key named enter", async () => {
    const h = await harness()
    expect(h.press("return")).toEqual({ kept: true, prevented: true })
    h.press("shift+return")
    h.press("return", "enter")
    expect(h.syncs()).toBe(3)
  })

  test("Enter while a sync runs does nothing, and still takes the key", async () => {
    const h = await harness({ open: true, loading: true })
    expect(h.press("return")).toEqual({ kept: true, prevented: true })
    expect(h.syncs()).toBe(0)
  })

  test("Esc closes it, whatever is held", async () => {
    const h = await harness()
    expect(h.press("ctrl+escape")).toEqual({ kept: true, prevented: true })
    expect(h.open()).toBe(false)
  })

  test("every other key is kept from the chain and left unprevented", async () => {
    const h = await harness()
    for (const name of ["j", "q", "s"]) expect(h.press(name)).toEqual({ kept: true, prevented: false })
    expect(h.open()).toBe(true)
    expect(h.syncs()).toBe(0)
  })

  test("Enter on the edits applies them instead of syncing, and not while an apply runs", async () => {
    const h = await harness({ focus: "edits" })
    h.press("return")
    expect([h.syncs(), h.applies()]).toEqual([0, 1])
    const busy = await harness({ focus: "edits", applying: true })
    busy.press("return")
    expect(busy.applies()).toBe(0)
  })

  test("Tab moves between comments and edits only when there are both", async () => {
    const h = await harness({ both: true })
    expect(h.press("tab")).toEqual({ kept: true, prevented: true })
    expect(h.focus()).toBe("edits")
    h.press("return")
    expect(h.applies()).toBe(1)
    h.press("tab")
    expect(h.focus()).toBe("comments")
    const single = await harness()
    single.press("tab")
    expect(single.focus()).toBe("comments")
  })

  test("o hands the ✗ edits to opencode from the Edits section, or with edits alone listed, never from the comments", async () => {
    const edits = await harness({ focus: "edits", both: true })
    expect(edits.press("o")).toEqual({ kept: true, prevented: true })
    expect(edits.handOffs()).toBe(1)
    const alone = await harness({ focus: "comments", both: false })
    alone.press("o")
    expect(alone.handOffs()).toBe(1)
    const comments = await harness({ focus: "comments", both: true })
    comments.press("o")
    expect(comments.handOffs()).toBe(0)
    const busy = await harness({ focus: "edits", applying: true })
    busy.press("o")
    expect(busy.handOffs()).toBe(0)
  })

  test("v hands the edits to opencode to verify from the Edits section, or with edits alone listed, never from the comments", async () => {
    const edits = await harness({ focus: "edits", both: true })
    expect(edits.press("v")).toEqual({ kept: true, prevented: true })
    expect([edits.verifies(), edits.handOffs(), edits.applies()]).toEqual([1, 0, 0])
    const alone = await harness({ focus: "comments", both: false })
    alone.press("v")
    expect(alone.verifies()).toBe(1)
    const comments = await harness({ focus: "comments", both: true })
    comments.press("v")
    expect(comments.verifies()).toBe(0)
    const busy = await harness({ focus: "edits", applying: true })
    busy.press("v")
    expect(busy.verifies()).toBe(0)
  })
})
