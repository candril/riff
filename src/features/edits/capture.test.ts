import { afterAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, unlink, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { hashLines } from "../../utils/line-hash"
import { captureEdit, editsFromHunks } from "./capture"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function file(content: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "riff-capture-"))
  roots.push(root)
  const path = join(root, "foo.ts")
  await writeFile(path, content)
  return path
}

describe("captureEdit", () => {
  test("keeps what the opener changed as hunks against the file before it ran", async () => {
    const path = await file("a\nif (a > b) {\nc\n")
    const hunks = await captureEdit(path, () => writeFile(path, "a\nif (a >= b) {\nc\nd\n"))
    expect(hunks).toEqual([
      { startLine: 2, endLine: 2, before: ["if (a > b) {"], after: ["if (a >= b) {"] },
      { startLine: 4, endLine: 3, before: [], after: ["d"] },
    ])
  })

  test("nothing changed, or only the final newline, is nothing kept", async () => {
    const path = await file("a\nb")
    expect(await captureEdit(path, async () => {})).toEqual([])
    expect(await captureEdit(path, () => writeFile(path, "a\nb\n"))).toEqual([])
  })

  test("a given baseline is diffed in place of the file as it read", async () => {
    // On a PR the opened file holds a pending edit; reverting it in nvim must read as a change back to the head.
    const path = await file("a\nB\n")
    const hunks = await captureEdit(path, () => writeFile(path, "a\nb\n"), { baseline: "a\nb\n" })
    expect(hunks).toEqual([])
    const kept = await captureEdit(path, () => writeFile(path, "a\nC\n"), { baseline: "a\nb\n" })
    expect(kept).toEqual([{ startLine: 2, endLine: 2, before: ["b"], after: ["C"] }])
  })

  test("a file nvim creates is all insertion; one it deletes is all deletion", async () => {
    const path = await file("x\n")
    await unlink(path)
    expect(await captureEdit(path, () => writeFile(path, "new\n"))).toEqual([{ startLine: 1, endLine: 0, before: [], after: ["new"] }])
    expect(await captureEdit(path, () => unlink(path))).toEqual([{ startLine: 1, endLine: 1, before: ["new"], after: [] }])
  })

  test("an opener that throws captures nothing and throws", async () => {
    const path = await file("a\n")
    await expect(captureEdit(path, () => Promise.reject(new Error("nvim failed")))).rejects.toThrow("nvim failed")
  })
})

describe("editsFromHunks", () => {
  test("one capture's hunks share a capture id and get their own ids and hash", () => {
    const now = new Date("2026-12-15T10:24:43.000Z")
    const edits = editsFromHunks(
      [
        { startLine: 2, endLine: 2, before: ["b"], after: ["B"] },
        { startLine: 5, endLine: 4, before: [], after: ["e"] },
      ],
      { kind: "pending", path: "src/foo.ts", base: "52b0fd1e", now }
    )
    expect(edits).toHaveLength(2)
    expect(edits[0]!.capture).toBe(edits[1]!.capture)
    expect(edits[0]!.id).not.toBe(edits[1]!.id)
    expect(edits[0]).toMatchObject({
      kind: "pending",
      path: "src/foo.ts",
      base: "52b0fd1e",
      created: "2026-12-15T10:24:43.000Z",
      beforeHash: hashLines(["b"]),
      state: { kind: "pending" },
    })
  })
})
