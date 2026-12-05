import { readFile, stat } from "node:fs/promises"
import { fileAsDiff, MAX_FILE_BYTES } from "../../providers/files"
import { setFileDiff, type AppState } from "../../state"
import type { FileContentState } from "../file-content/state"
import { isMarkdownFile } from "./render"
import type { RenderedMarkdownState } from "./state"

export async function openRenderedMarkdown(
  state: AppState,
  enabled: boolean,
  fileContent: Pick<FileContentState, "set">,
  rendered: Pick<RenderedMarkdownState, "toggle">,
): Promise<AppState> {
  if (!enabled || !state.fileMode || state.selectedFileIndex === null) return state
  const file = state.files[state.selectedFileIndex]
  if (!file || !isMarkdownFile(file.filename)) return state
  const text = await readMarkdown(file.filename)
  if (!text) return state

  fileContent.set(file.filename, text, text)
  rendered.toggle(file.filename)
  return setFileDiff(state, file.filename, fileAsDiff(file.filename, text))
}

async function readMarkdown(filename: string): Promise<string | null> {
  try {
    if ((await stat(filename)).size > MAX_FILE_BYTES) return null
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(filename))
  } catch {
    return null
  }
}
