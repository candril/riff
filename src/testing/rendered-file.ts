import { renderMarkdown } from "../features/rendered-markdown/render"
import { renderedTextWidth } from "../features/rendered-markdown/width"
import type { DiffLineMappingOptions } from "../vim-diff/types"

/** A new markdown file's diff, every line an addition. */
export function addedFileDiff(filename: string, source: string): string {
  const lines = source.replace(/\n$/, "").split("\n")
  return [
    `diff --git a/${filename} b/${filename}`,
    "new file mode 100644",
    "index 0000000..2222222",
    `--- /dev/null`,
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n")
}

/** The file shown rendered, reflowed as the app reflows it for a unified pane of `paneWidth`. */
export const renderedFile = (filename: string, source: string, paneWidth: number): DiffLineMappingOptions => ({
  outsideDiff: true,
  fileContents: new Map([[filename, source]]),
  renderedFiles: new Map([[filename, renderMarkdown(source, renderedTextWidth(paneWidth, false))]]),
})
