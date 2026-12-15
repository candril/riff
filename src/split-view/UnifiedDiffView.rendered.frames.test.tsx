import { TextAttributes } from "@opentui/core"
import { afterEach, expect, test } from "bun:test"
import { attributesAt, bgAt, fgAt, ints } from "../testing/frame"
import { addedFileDiff, renderedFile } from "../testing/rendered-file"
import { mountUnified } from "../testing/unified-frame"
import { theme } from "../theme"

const SPEC = [
  "# Contract names",
  "**Status**: In Progress, owner `subscriptions`",
  "## Links",
  "- [OSA-64962](https://jira.example.com/browse/OSA-64962)",
  "## Description",
  "- **Overview page**",
  "  - The card shows the name the customer chose for the contract",
  "    ([OSA-64962](https://jira.example.com/browse/OSA-64962)). Without one, it shows",
  "    the product name.",
  "    - Never empty",
  "### Code",
  "```ts",
  "const name = 1",
  "```",
].join("\n")

const WIDTH = 70

let mounted: Awaited<ReturnType<typeof mountUnified>> | null = null
afterEach(async () => {
  await mounted?.dispose()
  mounted = null
})

async function spec() {
  mounted = await mountUnified({
    raw: addedFileDiff("spec.md", SPEC),
    mode: "single",
    selectedFileIndex: 0,
    width: WIDTH,
    height: 30,
    // Off the rows under test, so none of them wears the cursor line's shade.
    cursor: { line: 2 },
    mappingOptions: renderedFile("spec.md", SPEC, WIDTH),
  })
  const rows = (await mounted.frame()).split("\n")
  const spans = mounted.setup.captureSpans()
  const at = (text: string) => {
    const y = rows.findIndex((row) => row.includes(text))
    expect(y).toBeGreaterThan(-1)
    return { x: rows[y]!.indexOf(text), y }
  }
  return { rows, spans, at }
}

test("a list item with a link in it wraps at the pane's edge, its rows under its text", async () => {
  const { rows, at } = await spec()
  const first = at("◦ The card shows the name the customer chose for the")
  // The source breaks after "contract" and after "shows"; the pane's edge decides instead.
  const second = at("contract (OSA-64962). Without one, it shows the product")
  const third = at("name.")
  expect([second.y, third.y]).toEqual([first.y + 1, first.y + 2])
  // Under the item's text, two cells past its marker.
  expect([second.x, third.x]).toEqual([first.x + 2, first.x + 2])
  expect(rows[first.y]!.length).toBeLessThanOrEqual(WIDTH)
  expect(rows.join("\n")).not.toContain("https://")
})

test("each list level has its own marker, indented under the text of the level above", async () => {
  const { at } = await spec()
  const top = at("• Overview page")
  const second = at("◦ The card")
  const third = at("▪ Never empty")
  expect(second.x).toBe(top.x + 2)
  expect(third.x).toBe(second.x + 2)
})

test("a first-level heading sits on a heavy rule, a second-level one on a light rule, a third on none", async () => {
  const { rows, spans, at } = await spec()
  const title = at("Contract names")
  expect(rows[title.y + 1]!.slice(title.x)).toMatch(/^━{40,}$/)
  expect(attributesAt(spans, title.x, title.y)! & TextAttributes.BOLD).toBeTruthy()
  expect(fgAt(spans, title.x, title.y + 1)).toEqual(ints(theme.overlay0))

  const links = at("Links")
  expect(rows[links.y + 1]!.slice(links.x)).toMatch(/^─{40,}$/)
  // The source packs the heading against the line above; the rendering sets it apart.
  expect(rows[links.y - 1]!.slice(links.x).trim()).toBe("")

  const code = at("Code")
  expect(attributesAt(spans, code.x, code.y)! & TextAttributes.BOLD).toBeTruthy()
  expect(rows[code.y + 1]).not.toMatch(/[━─]/)
})

test("inline code is a pill of surface0, and only as wide as the code", async () => {
  const { spans, at } = await spec()
  const code = at("subscriptions")
  expect(bgAt(spans, code.x, code.y)).toEqual(ints(theme.surface0))
  expect(bgAt(spans, code.x + "subscriptions".length - 1, code.y)).toEqual(ints(theme.surface0))
  expect(bgAt(spans, code.x - 1, code.y)).not.toEqual(ints(theme.surface0))
  expect(bgAt(spans, code.x + "subscriptions".length, code.y)).not.toEqual(ints(theme.surface0))
})

test("a link is underlined in blue", async () => {
  const { spans, at } = await spec()
  const link = at("OSA-64962")
  expect(fgAt(spans, link.x, link.y)).toEqual(ints(theme.blue))
  expect(attributesAt(spans, link.x, link.y)! & TextAttributes.UNDERLINE).toBeTruthy()
})

test("a code block is shaded across the pane from its language row to its closing fence", async () => {
  const { rows, spans, at } = await spec()
  const code = at("const name = 1")
  const surface0 = ints(theme.surface0)
  expect(rows[code.y - 1]!.slice(code.x).trim()).toBe("ts")
  for (const y of [code.y - 1, code.y, code.y + 1]) {
    expect(bgAt(spans, code.x, y)).toEqual(surface0)
    expect(bgAt(spans, WIDTH - 3, y)).toEqual(surface0)
  }
  expect(bgAt(spans, code.x, code.y - 2)).not.toEqual(surface0)
})
