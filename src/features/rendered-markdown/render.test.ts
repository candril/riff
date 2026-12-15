import { describe, expect, test } from "bun:test"
import { renderMermaid } from "../../utils/mermaid"
import { isMarkdownFile, renderMarkdown, type RenderedRow } from "./render"

const texts = (rows: readonly RenderedRow[]) => rows.map((row) => row.text)
const lines = (rows: readonly RenderedRow[]) => rows.map((row) => row.sourceLine)

/** The text each span covers, with its capture, so a test reads like the screen. */
const spanned = (row: RenderedRow) => row.spans.map(([from, to, capture]) => [row.text.slice(from, to), capture])

describe("renderMarkdown", () => {
  test("a heading drops its hashes and carries its level over the whole row", () => {
    const [row] = renderMarkdown("### Shipping")
    expect(row!.text).toBe("Shipping")
    expect(spanned(row!)).toEqual([["Shipping", "markup.heading.3"]])
  })

  test("the first two heading levels sit on a rule as wide as the text, heavy then light; the rest are bold alone", () => {
    const rows = renderMarkdown("# One\n\n## Two\n\n### Three", 30)
    expect(texts(rows)).toEqual(["One", "━".repeat(30), "", "Two", "─".repeat(30), "", "Three"])
    expect(lines(rows)).toEqual([1, 1, 2, 3, 3, 4, 5])
    expect(rows.map((row) => row.part)).toEqual([0, 1, undefined, 0, 1, undefined, undefined])
    expect(spanned(rows[1]!)).toEqual([["━".repeat(30), "rendered.rule"]])
    expect(spanned(rows[3]!)).toEqual([["Two", "markup.heading.2"]])
  })

  test("a setext heading's rule is drawn on its underline", () => {
    const rows = renderMarkdown("Title\n=====\nbody", 20)
    expect(rows.map((row) => [row.sourceLine, row.text])).toEqual([
      [1, "Title"],
      [2, "━".repeat(20)],
      [2, ""],
      [3, "body"],
    ])
  })

  test("blocks the source packs together are set apart, the blank row behind the block above", () => {
    const rows = renderMarkdown("## Links\n- one\n- two\n## Next\ntext", 20)
    expect(rows.map((row) => [row.sourceLine, row.part, row.text])).toEqual([
      [1, 0, "Links"],
      [1, 1, "─".repeat(20)],
      [1, 2, ""],
      [2, undefined, "• one"],
      [3, 0, "• two"],
      [3, 1, ""],
      [4, 0, "Next"],
      [4, 1, "─".repeat(20)],
      [4, 2, ""],
      [5, undefined, "text"],
    ])
  })

  test("a paragraph is reflowed to the width, whatever lines the source broke it over", () => {
    const rows = renderMarkdown("first line\nsecond line", 80)
    expect(rows).toEqual([{ text: "first line second line", sourceLine: 1, spans: [], lastLine: 2 }])
  })

  test("each reflowed row sits on the line its first word came from, and stands for the lines it swallowed", () => {
    const rows = renderMarkdown("aaaa bbbb cccc dddd\neeee\nffff gggg hhhh iiii jjjj", 16)
    expect(rows).toEqual([
      { text: "aaaa bbbb cccc", sourceLine: 1, spans: [], part: 0 },
      { text: "dddd eeee ffff", sourceLine: 1, spans: [], part: 1, lastLine: 2 },
      { text: "gggg hhhh iiii", sourceLine: 3, spans: [], part: 0 },
      { text: "jjjj", sourceLine: 3, spans: [], part: 1 },
    ])
  })

  test("a hard break ends the row, a word wider than the row keeps one to itself", () => {
    expect(texts(renderMarkdown("one  \ntwo three", 80))).toEqual(["one", "two three"])
    expect(texts(renderMarkdown("go to https://example.com/a/very/long/path now", 16))).toEqual([
      "go to",
      "https://example.com/a/very/long/path",
      "now",
    ])
  })

  test("width counts cells, so wide glyphs wrap where they reach the edge", () => {
    expect(texts(renderMarkdown("漢字漢字 漢字漢字 ab", 16))).toEqual(["漢字漢字", "漢字漢字 ab"])
  })

  test("inline markup becomes spans over its text, without the markers", () => {
    const [row] = renderMarkdown("a **b** *i* `c` ~~d~~ [t](https://example.com) ![pic](a.png)")
    expect(row!.text).toBe("a b i c d t ▣ pic")
    expect(spanned(row!)).toEqual([
      ["b", "markup.strong"],
      ["i", "markup.italic"],
      ["c", "rendered.code"],
      ["d", "markup.strikethrough"],
      ["t", "rendered.link"],
      ["▣ pic", "rendered.link"],
    ])
  })

  test("a span runs through the space a source line break became, and splits where the row wraps", () => {
    const joined = renderMarkdown("one **two\nthree** four", 80)
    expect(texts(joined)).toEqual(["one two three four"])
    expect(spanned(joined[0]!)).toEqual([["two three", "markup.strong"]])

    const wrapped = renderMarkdown("one **two three** four", 16)
    expect(texts(wrapped)).toEqual(["one two three", "four"])
    const split = renderMarkdown("one **twotwo threethree** four", 16)
    expect(texts(split)).toEqual(["one twotwo", "threethree four"])
    expect(spanned(split[0]!)).toEqual([["twotwo", "markup.strong"]])
    expect(spanned(split[1]!)).toEqual([["threethree", "markup.strong"]])
  })

  test("the span around another comes first, so the inner one paints over it", () => {
    const [row] = renderMarkdown("**[link](https://example.com)**")
    expect(spanned(row!)).toEqual([
      ["link", "markup.strong"],
      ["link", "rendered.link"],
    ])
  })

  test("escapes draw the character they escape", () => {
    expect(texts(renderMarkdown("not \\*em\\*"))).toEqual(["not *em*"])
  })

  test("bullets, numbers and task boxes mark list items, everything in an item hangs under its text", () => {
    const rows = renderMarkdown("- one\n- [ ] open\n  - [x] done\n\n3. three\n   - under", 80)
    expect(texts(rows)).toEqual(["• one", "☐ open", "  ☑ done", "", "3. three", "   ◦ under"])
    expect(lines(rows)).toEqual([1, 2, 3, 4, 5, 6])
    expect(spanned(rows[0]!)).toEqual([["• ", "markup.list"]])
    expect(spanned(rows[2]!)).toEqual([["☑ ", "markup.list"]])
    expect(spanned(rows[4]!)).toEqual([["3. ", "markup.list"]])
  })

  test("each level of a nested list has its own marker, three deep and round again", () => {
    const rows = renderMarkdown("- a\n  - b\n    - c\n      - d", 80)
    expect(texts(rows)).toEqual(["• a", "  ◦ b", "    ▪ c", "      • d"])
  })

  test("a list item with a link in it is reflowed whole, its rows aligned under its text", () => {
    const source = [
      "- Overview",
      "  - The card shows the name the customer chose for the contract",
      "    ([OSA-64962](https://jira.example.com/browse/OSA-64962)). Without one, it shows",
      "    the product name.",
    ].join("\n")
    const rows = renderMarkdown(source, 60)
    expect(texts(rows)).toEqual([
      "• Overview",
      "  ◦ The card shows the name the customer chose for the",
      "    contract (OSA-64962). Without one, it shows the product",
      "    name.",
    ])
    expect(lines(rows)).toEqual([1, 2, 2, 4])
    expect(rows.map((row) => row.lastLine)).toEqual([undefined, undefined, 3, undefined])
    expect(spanned(rows[2]!)).toEqual([["OSA-64962", "rendered.link"]])
  })

  test("a loose list keeps its blank lines blank, with no indent hanging in them", () => {
    expect(texts(renderMarkdown("- one\n\n  more\n\n- two", 80))).toEqual(["• one", "", "  more", "", "• two"])
  })

  test("inline markup inside a list item keeps its columns after the bullet", () => {
    const [row] = renderMarkdown("- a **b**")
    expect(row!.text).toBe("• a b")
    expect(spanned(row!)).toEqual([
      ["• ", "markup.list"],
      ["b", "markup.strong"],
    ])
  })

  test("a quote puts a bar before its children, dims them and reflows them inside it", () => {
    const rows = renderMarkdown("> quoted *text*\n>\n> - item", 80)
    expect(texts(rows)).toEqual(["│ quoted text", "│ ", "│ • item"])
    expect(lines(rows)).toEqual([1, 2, 3])
    expect(spanned(rows[0]!)).toEqual([
      ["│ ", "rendered.quote.bar"],
      ["quoted text", "rendered.quote"],
      ["text", "markup.italic"],
    ])
    expect(texts(renderMarkdown("> one two three four\n> five six", 16))).toEqual(["│ one two three", "│ four five six"])
  })

  test("a rule runs the width of the text", () => {
    expect(renderMarkdown("---", 50)).toEqual([{ text: "─".repeat(50), sourceLine: 1, spans: [[0, 50, "rendered.rule"]] }])
  })

  test("a fenced block is shaded from fence to fence, the opening one naming its language", () => {
    const rows = renderMarkdown("```ts\nconst a = 1\n\nconst b = 2\n```")
    expect(texts(rows)).toEqual(["ts", "const a = 1", "", "const b = 2", ""])
    expect(lines(rows)).toEqual([1, 2, 3, 4, 5])
    expect(rows.every((row) => row.shade === "code")).toBe(true)
    expect(rows.every((row) => !row.text.startsWith("```"))).toBe(true)
    expect(spanned(rows[0]!)).toEqual([["ts", "rendered.code.language"]])
    expect(spanned(rows[1]!)).toEqual([["const a = 1", "markup.raw.block"]])
    expect(texts(renderMarkdown("```\nplain\n```"))).toEqual(["", "plain", ""])
  })

  test("a fenced block in a known language carries its block for a parse of its own", () => {
    const rows = renderMarkdown("```ts\nconst a = 1\n\nconst b = 2\n```")
    const block = "const a = 1\n\nconst b = 2\n"
    expect(rows.map((row) => row.code)).toEqual([
      undefined,
      { filetype: "typescript", block, at: 0 },
      { filetype: "typescript", block, at: 1 },
      { filetype: "typescript", block, at: 2 },
      undefined,
    ])
    expect(spanned(rows[1]!)).toEqual([["const a = 1", "markup.raw.block"]])
  })

  test("a block with no language, an indented block and a mermaid block carry no parse", () => {
    for (const source of ["```\nconst a = 1\n```", "para\n\n    const a = 1", "```mermaid\ngraph TD\n```"]) {
      const rows = renderMarkdown(source)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.code === undefined)).toBe(true)
    }
  })

  test("a fenced block inside a list item keeps its flat colour in the item's columns", () => {
    const rows = renderMarkdown("- item\n\n  ```ts\n  const a = 1\n  ```")
    const code = rows.find((row) => row.text.includes("const"))!
    expect(code.text).toBe("  const a = 1")
    expect(spanned(code)).toEqual([["const a = 1", "markup.raw.block"]])
    expect(code.code).toBeUndefined()
  })

  test("a mermaid block draws its diagram, every row on the opening fence", () => {
    const rows = renderMarkdown("intro\n\n```mermaid\ngraph TD\nA-->B\n```\nafter")
    const drawing = renderMermaid("graph TD\nA-->B").lines
    expect(drawing.length).toBeGreaterThan(0)
    expect(texts(rows)).toEqual(["intro", "", ...drawing, "", "after"])
    const diagram = rows.slice(2, -2)
    expect(diagram.every((row) => row.sourceLine === 3 && row.lastLine === 6)).toBe(true)
    expect(diagram.map((row) => row.part)).toEqual(drawing.map((_, index) => index))
    expect(diagram.every((row) => row.code === undefined && row.spans.length === 0)).toBe(true)
    expect(rows.slice(-2)).toEqual([
      { text: "", sourceLine: 3, spans: [], part: drawing.length },
      { text: "after", sourceLine: 7, spans: [] },
    ])
  })

  test("a mermaid fence is told by its first word in any case", () => {
    const rows = renderMarkdown("```Mermaid title\ngraph TD\nA-->B\n```")
    expect(texts(rows)).toEqual(renderMermaid("graph TD\nA-->B").lines)
  })

  test("an unclosed mermaid block's rows stand for every line to the end", () => {
    const rows = renderMarkdown("```mermaid\ngraph TD\nA-->B")
    expect(rows.every((row) => row.sourceLine === 1 && row.lastLine === 3)).toBe(true)
  })

  test("a mermaid block riff cannot draw, or an empty one, stays its source block", () => {
    expect(texts(renderMarkdown('```mermaid\npie\n"a": 1\n```'))).toEqual(["mermaid", "pie", '"a": 1', ""])
    expect(texts(renderMarkdown("```mermaid\n```"))).toEqual(["mermaid", ""])
    expect(texts(renderMarkdown("```mermaid\ngraph TD\n```"))).toEqual(["mermaid", "graph TD", ""])
  })

  test("a blank line inside a drawn mermaid block adds no row", () => {
    const rows = renderMarkdown("```mermaid\ngraph TD\n\nA-->B\n```")
    expect(texts(rows)).toEqual(renderMermaid("graph TD\n\nA-->B").lines)
    expect(rows.every((row) => row.sourceLine === 1)).toBe(true)
  })

  test("a mermaid block inside a list item is drawn in the item's columns", () => {
    const rows = renderMarkdown("- item\n\n  ```mermaid\n  graph TD\n  A-->B\n  ```")
    const drawing = renderMermaid("graph TD\nA-->B").lines
    const diagram = rows.filter((row) => row.sourceLine === 3)
    expect(diagram.map((row) => row.text)).toEqual(drawing.map((line) => `  ${line}`))
    expect(diagram.map((row) => row.part)).toEqual(drawing.map((_, index) => index))
  })

  test("an indented block loses its four-space indent", () => {
    const rows = renderMarkdown("para\n\n    code here\n      nested")
    expect(texts(rows)).toEqual(["para", "", "code here", "  nested"])
    expect(lines(rows)).toEqual([1, 2, 3, 4])
  })

  test("a table drops its pipes: columns set apart by space, the header bold over a rule per column", () => {
    const rows = renderMarkdown("| name | n |\n|---|--:|\n| `one` | 1 |\n| twelve | 12 |")
    expect(texts(rows)).toEqual(["name     n", "──────  ──", "one      1", "twelve  12"])
    expect(lines(rows)).toEqual([1, 2, 3, 4])
    expect(spanned(rows[0]!)).toEqual([
      ["name", "rendered.table.header"],
      ["n", "rendered.table.header"],
    ])
    expect(spanned(rows[1]!)).toEqual([["──────  ──", "rendered.rule"]])
    expect(spanned(rows[2]!)).toEqual([["one", "rendered.code"]])
  })

  test("a table keeps its rows whole however narrow the text is", () => {
    const rows = renderMarkdown("| a | b |\n|---|---|\n| one two three four five | six seven eight nine |", 16)
    expect(texts(rows).at(-1)).toBe("one two three four five  six seven eight nine")
  })

  test("html stays as its source lines", () => {
    const rows = renderMarkdown("<details>\n<summary>x</summary>\n</details>")
    expect(texts(rows)).toEqual(["<details>", "<summary>x</summary>", "</details>"])
    expect(lines(rows)).toEqual([1, 2, 3])
  })

  test("every row of a mixed document sits on a source line, in order", () => {
    const source = [
      "# Guide", // 1
      "", // 2
      "Some **bold** and", // 3
      "a second line.", // 4
      "", // 5
      "- one", // 6
      "- [x] two", // 7
      "  - nested", // 8
      "", // 9
      "> quoted", // 10
      "", // 11
      "```ts", // 12
      "const a = 1", // 13
      "```", // 14
      "", // 15
      "| a | b |", // 16
      "|---|---|", // 17
      "| 1 | 22 |", // 18
      "", // 19
      "---", // 20
      "", // 21
      "<div>hi</div>", // 22
    ].join("\n")

    expect(renderMarkdown(source, 40).map((row) => [row.sourceLine, row.text])).toEqual([
      [1, "Guide"],
      [1, "━".repeat(40)],
      [2, ""],
      [3, "Some bold and a second line."],
      [5, ""],
      [6, "• one"],
      [7, "☑ two"],
      [8, "  ◦ nested"],
      [9, ""],
      [10, "│ quoted"],
      [11, ""],
      [12, "ts"],
      [13, "const a = 1"],
      [14, ""],
      [15, ""],
      [16, "a  b"],
      [17, "─  ──"],
      [18, "1  22"],
      [19, ""],
      [20, "─".repeat(40)],
      [21, ""],
      [22, "<div>hi</div>"],
    ])
  })

  test("an empty document renders no rows", () => {
    expect(renderMarkdown("")).toEqual([])
  })
})

describe("isMarkdownFile", () => {
  test("knows the markdown extensions and nothing else", () => {
    expect(isMarkdownFile("README.md")).toBe(true)
    expect(isMarkdownFile("docs/a.MARKDOWN")).toBe(true)
    expect(isMarkdownFile("page.mdx")).toBe(true)
    expect(isMarkdownFile("src/app.ts")).toBe(false)
    expect(isMarkdownFile("md")).toBe(false)
  })
})
