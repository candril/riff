import { describe, expect, test } from "bun:test"
import { createEditWorkspaceLock, editWorkspaceBusy, editWorkspaceKey, withEditWorkspace } from "./workspace-lock"
import { capturePrEdit } from "./open"
import { editFiles } from "../../storage/edits"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"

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

  test("a ge on a PR waits for an apply holding the same repo's workspace", async () => {
    const lock = createEditWorkspaceLock()
    const pr = { owner: "dg", repo: "shop", headRef: "feat" }
    let releaseApply = () => {}
    const apply = lock.run(editWorkspaceKey(pr), () => new Promise<void>((resolve) => (releaseApply = resolve)))
    const home = await mkdtemp(join(tmpdir(), "riff-edits-lock-"))
    const calls: string[] = []
    let waited = false
    const capture = capturePrEdit(
      {
        source: "gh:dg/shop#1",
        files: editFiles(home),
        pr,
        head: "h",
        path: "a.ts",
        editor: () => async () => {},
        onWait: () => (waited = true),
      },
      {
        lock,
        findClone: async () => null,
        exists: () => true,
        exec: async (argv) => {
          calls.push(argv.join(" "))
          return { code: 0, stdout: "", stderr: "" }
        },
      }
    )
    await Promise.resolve()
    expect(waited).toBe(true)
    expect(lock.busy("dg/shop")).toBe(true)
    releaseApply()
    await apply
    expect((await capture).kind).toBe("no-clone")
    expect(lock.busy("dg/shop")).toBe(false)
    await rm(home, { recursive: true, force: true })
  })
})
