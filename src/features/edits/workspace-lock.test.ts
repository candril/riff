import { describe, expect, test } from "bun:test"
import { editWorkspaceBusy, withEditWorkspace } from "./workspace-lock"

describe("the edit workspace lock", () => {
  test("runs for one repo one at a time, in order, and a failure does not block the next", async () => {
    const order: string[] = []
    let releaseFirst = () => {}
    const first = withEditWorkspace("dg/shop", async () => {
      order.push("first in")
      await new Promise<void>((resolve) => (releaseFirst = resolve))
      order.push("first out")
      throw new Error("boom")
    })
    let waited = 0
    const second = withEditWorkspace("dg/shop", async () => void order.push("second"), { onWait: () => waited++ })
    const other = withEditWorkspace("dg/other", async () => void order.push("other"))
    await other
    expect(order).toEqual(["first in", "other"])
    expect(editWorkspaceBusy("dg/shop")).toBe(true)
    releaseFirst()
    await expect(first).rejects.toThrow("boom")
    await second
    expect(order).toEqual(["first in", "other", "first out", "second"])
    expect(waited).toBe(1)
    expect(editWorkspaceBusy("dg/shop")).toBe(false)
  })
})
