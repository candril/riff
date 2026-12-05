import { afterEach, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildLineMapping } from "../../app/init"
import { MAX_FILE_BYTES, fileAsDiff } from "../../providers/files"
import { createInitialState } from "../../state"
import { parseDiff } from "../../utils/diff-parser"
import { buildFileTree } from "../../utils/file-tree"
import { createDiffOptionsState } from "../diff-view/options-state"
import { createFileContentState } from "../file-content/state"
import { createBlockFoldsState } from "../folds/block-folds-state"
import { createFileFoldsState } from "../folds/file-folds-state"
import { createRenderedMarkdownState } from "./state"
import { openRenderedMarkdown } from "./startup"

let dir: string | undefined
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = undefined
})

async function fixture(extension = "md", content: string | Uint8Array = "# A spec\n\n**Read me**\n") {
  dir = await mkdtemp(join(tmpdir(), "riff-render-"))
  const filename = join(dir, `a spec.${extension}`)
  await writeFile(filename, content)
  const files = parseDiff(fileAsDiff(filename, ""))
  const state = {
    ...createInitialState(files, buildFileTree(files), "local", ""),
    fileMode: true,
    selectedFileIndex: 0,
  }
  return { state, filename, fileContent: createFileContentState(), rendered: createRenderedMarkdownState() }
}

test.each(["md", "markdown", "mdx"])("--render starts a .%s file rendered with source line anchors and a reversible toggle", async (extension) => {
  const { state, filename, fileContent, rendered } = await fixture(extension)
  const opened = await openRenderedMarkdown(state, true, fileContent, rendered)
  const mapping = () => buildLineMapping(
    opened, createDiffOptionsState({ wrap: false, alignMarkdownTables: true }),
    fileContent, createBlockFoldsState(), createFileFoldsState(), rendered,
  )
  expect([...rendered.files()]).toEqual([filename])
  expect(mapping().allLines.some((row) => row.rendered && row.content === "A spec" && row.newLineNum === 1)).toBe(true)
  rendered.toggle(filename)
  expect(mapping().allLines.some((row) => !row.rendered && row.content === "# A spec")).toBe(true)
})

test("without --render the file stays source", async () => {
  const { state, fileContent, rendered } = await fixture()
  expect(await openRenderedMarkdown(state, false, fileContent, rendered)).toBe(state)
  expect(rendered.files().size).toBe(0)
})

test("non-markdown files and non-file-mode views stay unchanged", async () => {
  const { state, fileContent, rendered } = await fixture("ts")
  expect(await openRenderedMarkdown(state, true, fileContent, rendered)).toBe(state)
  const diff = { ...state, fileMode: false }
  expect(await openRenderedMarkdown(diff, true, fileContent, rendered)).toBe(diff)
  expect(rendered.files().size).toBe(0)
})

test.each(["", new Uint8Array([0xff]), "x".repeat(MAX_FILE_BYTES + 1)])("empty, binary and oversized markdown keep the ordinary view", async (content) => {
  const { state, fileContent, rendered } = await fixture("md", content)
  expect(await openRenderedMarkdown(state, true, fileContent, rendered)).toBe(state)
  expect(rendered.files().size).toBe(0)
})

test("an unreadable markdown file keeps the ordinary view", async () => {
  const { state, filename, fileContent, rendered } = await fixture()
  await rm(filename)
  expect(await openRenderedMarkdown(state, true, fileContent, rendered)).toBe(state)
  expect(rendered.files().size).toBe(0)
})
