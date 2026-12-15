import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, readdir, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import type { Edit } from "../features/edits/types"
import { deleteEdit, editFiles, editsDir, loadEdits, replaceFileEdits, writeEdit } from "./edits"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "riff-edits-"))
  roots.push(root)
  return root
}

const SOURCE = "gh:owner/repo#7"

const edit = (id: string, over: Partial<Edit> = {}): Edit => ({
  id,
  kind: "pending",
  path: "src/a.ts",
  base: "sha1",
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

describe("edit store", () => {
  test("edits round-trip, one file each, by file then line", async () => {
    const dir = await home()
    const b = edit("b", { path: "src/b.ts", startLine: 1, endLine: 1 })
    const a2 = edit("a2", { startLine: 9, endLine: 8, before: [], state: { kind: "failed", reason: "not found" } })
    const a1 = edit("a1")
    for (const e of [b, a2, a1]) await writeEdit(SOURCE, e, dir)
    expect((await readdir(editsDir(SOURCE, dir))).sort()).toEqual(["a1.md", "a2.md", "b.md"])
    expect(await loadEdits(SOURCE, dir)).toEqual([a1, a2, b])
  })

  test("no folder yet is no edits; a broken file or stray is skipped", async () => {
    const dir = await home()
    expect(await loadEdits(SOURCE, dir)).toEqual([])
    await writeEdit(SOURCE, edit("good"), dir)
    await writeFile(join(editsDir(SOURCE, dir), "bad.md"), "---\nid: bad\n---\n")
    await writeFile(join(editsDir(SOURCE, dir), "stray.txt"), "x")
    expect((await loadEdits(SOURCE, dir)).map((e) => e.id)).toEqual(["good"])
  })

  test("writing an id again rewrites it; deleting one that is gone is fine", async () => {
    const dir = await home()
    await writeEdit(SOURCE, edit("e"), dir)
    await writeEdit(SOURCE, edit("e", { state: { kind: "failed", reason: "x" } }), dir)
    expect((await loadEdits(SOURCE, dir)).map((e) => e.state)).toEqual([{ kind: "failed", reason: "x" }])
    await deleteEdit(SOURCE, "e", dir)
    await deleteEdit(SOURCE, "e", dir)
    expect(await loadEdits(SOURCE, dir)).toEqual([])
  })

  test("a capture replaces the file's edits of its kind and leaves the rest", async () => {
    const dir = await home()
    const files = editFiles(dir)
    await files.writeEdit(SOURCE, edit("old1"))
    await files.writeEdit(SOURCE, edit("old2", { startLine: 7, endLine: 7 }))
    await files.writeEdit(SOURCE, edit("other-file", { path: "src/b.ts" }))
    await files.writeEdit(SOURCE, edit("hand", { kind: "hand" }))
    const removed = await replaceFileEdits(SOURCE, "pending", "src/a.ts", [edit("new1", { capture: "c2" })], dir)
    expect(removed.map((e) => e.id).sort()).toEqual(["old1", "old2"])
    expect((await files.loadEdits(SOURCE)).map((e) => e.id).sort()).toEqual(["hand", "new1", "other-file"])
  })

  test("many writers at once all land, with no temp file left", async () => {
    const dir = await home()
    await Promise.all(Array.from({ length: 30 }, (_, i) => writeEdit(SOURCE, edit(`e${i}`, { startLine: i + 1, endLine: i + 1 }), dir)))
    expect(await loadEdits(SOURCE, dir)).toHaveLength(30)
    expect((await readdir(editsDir(SOURCE, dir))).filter((f) => f.endsWith(".tmp"))).toEqual([])
  })
})
