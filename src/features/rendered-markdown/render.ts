/**
 * A markdown file drawn as its reader sees it.
 *
 * The rows replace the file's diff rows, so everything that addresses a
 * line — the cursor, search, marks, comments — has to keep finding one.
 * Prose is reflowed to the width it is drawn at, as GitHub reflows it, so a
 * row is no longer one source line: each row sits on the source line its
 * first word came from, rows that share a line are told apart by `part`,
 * and a row that swallowed the lines after it stands for them through
 * `lastLine`. Code, tables and diagrams keep their lines.
 */
import { Lexer, type Token, type Tokens } from "marked"
import { cellsOf } from "../../diff-rows/cells"
import type { CaptureSpan } from "../../diff-rows/segments"
import { MARKDOWN_FILE } from "../../utils/markdown-tables"
import { getFiletypeFromFence } from "../../vim-diff/filetype"
import type { RenderedCode } from "../../vim-diff/types"
import { isMermaidFence, renderMermaidBlock } from "./render-mermaid"

export interface RenderedRow {
  text: string
  /** 1-based line in the source the row was rendered from. */
  sourceLine: number
  /** Columns in `text`. */
  spans: readonly CaptureSpan[]
  /** Set on a row of a fenced block in a language riff can parse; `spans`
   *  stays the flat colour until that parse lands. */
  code?: RenderedCode
  /** 0-based index among the rows drawn from `sourceLine`, set when one
   *  line draws several: a reflowed line, a heading with its rule, a diagram. */
  part?: number
  /** The last source line the row stands for, when it stands for several. */
  lastLine?: number
  /** The row's background runs the pane's width: a code block's rows. */
  shade?: "code"
}

/** What a file is rendered at before the pane it is drawn in has been measured. */
export const DEFAULT_RENDER_WIDTH = 80
// Below this a hanging indent leaves no room for a word.
const MIN_TEXT_WIDTH = 16

const BULLETS = ["•", "◦", "▪"]
const QUOTE_BAR = "│ "
const TABLE_GAP = "  "
const HEADING_RULES: Record<number, string> = { 1: "━", 2: "─" }

interface Context {
  /** Cells the block has to itself, after the markers and bars around it. */
  width: number
  /** How many lists the block is inside. */
  listDepth: number
  /** The first row of each of the document's own blocks, which it sets apart; unset inside a block. */
  blockStarts?: WeakSet<RenderedRow>
}

export function isMarkdownFile(filename: string): boolean {
  return MARKDOWN_FILE.test(filename)
}

export function renderMarkdown(source: string, width = DEFAULT_RENDER_WIDTH): RenderedRow[] {
  const blockStarts = new WeakSet<RenderedRow>()
  const rows = renderBlocks(source, 1, { width: Math.max(MIN_TEXT_WIDTH, width), listDepth: 0, blockStarts })
  return numberParts(spaceBlocks(rows, blockStarts))
}

function renderBlocks(source: string, firstLine: number, context: Context): RenderedRow[] {
  const rows: RenderedRow[] = []
  let line = firstLine
  for (const token of Lexer.lex(source, { gfm: true })) {
    const block = renderBlock(token, line, context)
    if (block.length > 0) context.blockStarts?.add(block[0]!)
    rows.push(...block)
    line += countNewlines(token.raw)
  }
  return withBlankLines(rows, source, firstLine)
}

/**
 * A blank line belongs to no block, but it is still a line the cursor and a
 * comment can land on, and dropping it would squash the document's rhythm.
 */
function withBlankLines(rows: RenderedRow[], source: string, firstLine: number): RenderedRow[] {
  const covered = new Set(
    rows.flatMap((row) =>
      Array.from({ length: (row.lastLine ?? row.sourceLine) - row.sourceLine + 1 }, (_, index) => row.sourceLine + index),
    ),
  )
  const sourceLines = source === "" ? [] : source.split("\n")
  // The newline that ends the last line does not start another.
  if (source.endsWith("\n")) sourceLines.pop()

  const blanks = sourceLines.flatMap((text, index) => {
    const sourceLine = firstLine + index
    return text.trim() === "" && !covered.has(sourceLine) ? [{ text: "", sourceLine, spans: [] }] : []
  })
  if (blanks.length === 0) return rows
  return [...rows, ...blanks].sort((a, b) => a.sourceLine - b.sourceLine)
}

/**
 * GitHub sets every block apart with a margin, whether or not the source
 * left a blank line: a heading packed against its text, a list straight
 * under its paragraph. The blank row this adds sits on the line of the
 * block it is under, behind that block's rows, so a jump to either line
 * lands on text.
 */
function spaceBlocks(rows: readonly RenderedRow[], blockStarts: WeakSet<RenderedRow>): RenderedRow[] {
  return rows.flatMap((row, index) => {
    const before = rows[index - 1]
    const packed = blockStarts.has(row) && before !== undefined && before.text !== "" && !(before.shade && row.shade)
    return packed ? [{ text: "", sourceLine: before.sourceLine, spans: [] }, row] : [row]
  })
}

/** Rows drawn from one source line each need a key of their own. */
function numberParts(rows: readonly RenderedRow[]): RenderedRow[] {
  const perLine = new Map<number, number>()
  for (const row of rows) perLine.set(row.sourceLine, (perLine.get(row.sourceLine) ?? 0) + 1)
  const next = new Map<number, number>()
  return rows.map((row) => {
    const { part: _part, ...rest } = row
    if (perLine.get(row.sourceLine) === 1) return rest
    const part = next.get(row.sourceLine) ?? 0
    next.set(row.sourceLine, part + 1)
    return { ...rest, part }
  })
}

function renderBlock(token: Token, line: number, context: Context): RenderedRow[] {
  switch (token.type) {
    case "space":
      return []
    case "heading":
      return renderHeading(token as Tokens.Heading, line, context)
    case "paragraph":
      return reflow(inline((token as Tokens.Paragraph).tokens), line, context.width)
    case "list":
      return renderList(token as Tokens.List, line, context)
    case "blockquote":
      return renderQuote(token as Tokens.Blockquote, line, context)
    case "hr":
      return [rule("─", context.width, line)]
    case "code":
      return renderCode(token as Tokens.Code, line)
    case "table":
      return renderTable(token as Tokens.Table, line)
    default:
      return rawLines(token.raw).map((text, index) => ({ text, sourceLine: line + index, spans: [] }))
  }
}

function rule(char: string, width: number, sourceLine: number): RenderedRow {
  return { text: char.repeat(width), sourceLine, spans: [[0, width, "rendered.rule"]] }
}

/**
 * One font size leaves weight, colour and a rule to say how deep a heading
 * is: the first level sits on a heavy rule, the second on a light one, as
 * GitHub underlines both, and the rest are bold alone.
 */
function renderHeading(token: Tokens.Heading, line: number, context: Context): RenderedRow[] {
  const capture = `markup.heading.${token.depth}`
  const rows: RenderedRow[] = reflow(inline(token.tokens), line, context.width).map((row) => ({
    ...row,
    spans: [[0, row.text.length, capture] as const, ...row.spans],
  }))
  if (rows.length === 0) return rows
  const underline = HEADING_RULES[token.depth]
  // A setext heading's own underline is the line its rule is drawn on.
  if (underline) rows.push(rule(underline, context.width, line + rawLines(token.raw).length - 1))
  return rows
}

function renderList(token: Tokens.List, line: number, context: Context): RenderedRow[] {
  const start = typeof token.start === "number" ? token.start : 1
  const dot = BULLETS[context.listDepth % BULLETS.length]!
  let itemLine = line
  return token.items.flatMap((item, index) => {
    const marker = item.task ? (item.checked ? "☑ " : "☐ ") : token.ordered ? `${start + index}. ` : `${dot} `
    const bullet = token.ordered && item.task ? `${start + index}. ${marker}` : marker
    // Everything in the item hangs under its text, so a wrapped line never slides under the marker.
    const indent = " ".repeat(bullet.length)
    const sourceLine = itemLine
    const content = renderBlocks(item.text, sourceLine, {
      width: Math.max(MIN_TEXT_WIDTH, context.width - bullet.length),
      listDepth: context.listDepth + 1,
    })
    itemLine += countNewlines(item.raw)

    if (content.length === 0) return [{ text: bullet, sourceLine, spans: [[0, bullet.length, "markup.list"]] }]
    const [first, ...rest] = content
    return [...prefixRows([first!], bullet, "markup.list"), ...prefixRows(rest, indent)]
  })
}

function renderQuote(token: Tokens.Blockquote, line: number, context: Context): RenderedRow[] {
  const inner = renderBlocks(token.text, line, {
    width: Math.max(MIN_TEXT_WIDTH, context.width - QUOTE_BAR.length),
    listDepth: context.listDepth,
  })
  const quoted = inner.map((row) => ({
    ...row,
    spans: row.text.length > 0 ? [[0, row.text.length, "rendered.quote"] as const, ...row.spans] : row.spans,
  }))
  return prefixRows(quoted, QUOTE_BAR, "rendered.quote.bar")
}

/**
 * A fenced block is shaded from its opening fence to its closing one, so
 * the fences are its padding rather than markup: the opening one names the
 * language, the closing one is empty.
 */
function renderCode(token: Tokens.Code, line: number): RenderedRow[] {
  const source = rawLines(token.raw)
  const block = (text: string, sourceLine: number): RenderedRow => ({
    text,
    sourceLine,
    spans: text.length > 0 ? [[0, text.length, "markup.raw.block"]] : [],
    shade: "code",
  })

  if (token.codeBlockStyle === "indented") {
    return source.map((text, index) => block(text.replace(/^( {1,4}|\t)/, ""), line + index))
  }

  if (isMermaidFence(token.lang ?? "")) {
    const drawn = renderMermaidBlock(token.text, line, line + source.length - 1)
    if (drawn) return drawn
  }

  const closed = source.length > 1 && /^\s*(```|~~~)/.test(source.at(-1)!)
  const contentLines = source.length - 1 - (closed ? 1 : 0)
  const lines = token.text.split("\n")
  const text = Array.from({ length: contentLines }, (_, index) => lines[index] ?? "")
  const rows = text.map((content, index) => block(content, line + 1 + index))
  const filetype = getFiletypeFromFence(token.lang ?? "")
  const code = `${text.join("\n")}\n`
  const language = (token.lang ?? "").trim().split(/\s+/)[0] ?? ""
  return [
    {
      text: language,
      sourceLine: line,
      spans: language ? [[0, language.length, "rendered.code.language"]] : [],
      shade: "code",
    },
    ...(filetype ? rows.map((row, at) => ({ ...row, code: { filetype, block: code, at } })) : rows),
    ...(closed ? [{ text: "", sourceLine: line + source.length - 1, spans: [], shade: "code" as const }] : []),
  ]
}

/**
 * A table without its pipes: columns set apart by space, the header bold
 * over a rule per column. Its rows keep their lines and are never wrapped,
 * so a wide table scrolls sideways rather than breaking its columns.
 */
function renderTable(token: Tokens.Table, line: number): RenderedRow[] {
  const header = token.header.map((cell) => inline(cell.tokens))
  const body = token.rows.map((row) => row.map((cell) => inline(cell.tokens)))
  const widths = header.map((cell, column) =>
    Math.max(1, cellsOf(cell.text), ...body.map((row) => cellsOf(row[column]?.text ?? ""))),
  )

  const drawRow = (cells: readonly Inline[], sourceLine: number, capture?: string): RenderedRow => {
    let text = ""
    const spans: CaptureSpan[] = []
    widths.forEach((width, column) => {
      const cell = cells[column] ?? { text: "", spans: [] }
      const spare = width - cellsOf(cell.text)
      const align = token.align[column]
      const left = align === "right" ? spare : align === "center" ? Math.floor(spare / 2) : 0
      if (column > 0) text += TABLE_GAP
      const from = text.length + left
      text += " ".repeat(left) + cell.text + " ".repeat(spare - left)
      if (capture && cell.text.length > 0) spans.push([from, from + cell.text.length, capture])
      spans.push(...cell.spans.map(([start, end, name]) => [start + from, end + from, name] as const))
    })
    return { text: text.trimEnd(), sourceLine, spans }
  }

  const rules = widths.map((width) => "─".repeat(width)).join(TABLE_GAP)
  return [
    drawRow(header, line, "rendered.table.header"),
    { text: rules, sourceLine: line + 1, spans: [[0, rules.length, "rendered.rule"]] },
    ...body.map((row, index) => drawRow(row, line + 2 + index)),
  ]
}

interface Inline {
  /** A newline is a line break in the source: a soft one unless `breaks` holds its offset. */
  text: string
  spans: CaptureSpan[]
  breaks?: Set<number>
}

const INLINE_CAPTURES: Record<string, string> = {
  strong: "markup.strong",
  em: "markup.italic",
  del: "markup.strikethrough",
  link: "rendered.link",
}

function inline(tokens: readonly Token[]): Inline {
  const out = { text: "", spans: [] as CaptureSpan[], breaks: new Set<number>() }
  walkInline(tokens, out)
  return out
}

function walkInline(tokens: readonly Token[], out: Required<Inline>): void {
  for (const token of tokens) {
    const capture = INLINE_CAPTURES[token.type]
    if (capture) {
      // Its place is taken before its children take theirs: spans stay in the order they open, the outer one
      // first, so the one inside paints over it.
      const from = out.text.length
      const at = out.spans.length
      out.spans.push([from, from, capture])
      walkInline((token as Tokens.Strong).tokens, out)
      if (out.text.length > from) out.spans[at] = [from, out.text.length, capture]
      else out.spans.splice(at, 1)
      continue
    }

    switch (token.type) {
      case "text":
        if ("tokens" in token && token.tokens) walkInline(token.tokens, out)
        else out.text += (token as Tokens.Text).text
        break
      case "escape":
        out.text += (token as Tokens.Escape).text
        break
      case "codespan": {
        const from = out.text.length
        out.text += codespanText(token.raw)
        if (out.text.length > from) out.spans.push([from, out.text.length, "rendered.code"])
        break
      }
      case "image": {
        // Named rather than drawn, as the PR description names its pictures.
        const from = out.text.length
        out.text += `▣ ${(token as Tokens.Image).text || (token as Tokens.Image).href}`
        out.spans.push([from, out.text.length, "rendered.link"])
        break
      }
      case "br":
        out.breaks.add(out.text.length)
        out.text += "\n"
        break
      default:
        out.text += token.raw
    }
  }
}

/**
 * Taken from the raw span rather than marked's text, which turns a newline
 * inside the span into a space: the newlines are what count the source
 * lines a row came from.
 */
function codespanText(raw: string): string {
  const body = raw.replace(/^`+/, "").replace(/`+$/, "")
  return body.length > 2 && body.startsWith(" ") && body.endsWith(" ") && body.trim() !== "" ? body.slice(1, -1) : body
}

const isSpace = (char: string) => char === " " || char === "\t" || char === "\n"

/**
 * A paragraph's words laid into rows of `width` cells, whatever lines the
 * source broke them over: a soft break is a space, and only a hard break
 * ends a row early. A word wider than the row keeps a row to itself and
 * runs past the edge, since a link cut in two is no link.
 */
function reflow(content: Inline, line: number, width: number): RenderedRow[] {
  const { text, breaks } = content
  // Per drawn character, the offset in `text` it came from: spans and source lines are both found through it.
  const laid: { text: string; from: number[] }[] = []
  let row = { text: "", from: [] as number[] }
  let cells = 0
  let gap = -1
  const close = () => {
    laid.push(row)
    row = { text: "", from: [] }
    cells = 0
    gap = -1
  }

  let at = 0
  while (at < text.length) {
    if (isSpace(text[at]!)) {
      const start = at
      let hard = false
      while (at < text.length && isSpace(text[at]!)) {
        if (breaks?.has(at)) hard = true
        at++
      }
      if (hard) close()
      else gap = start
      continue
    }
    const start = at
    while (at < text.length && !isSpace(text[at]!)) at++
    const word = text.slice(start, at)
    const wordCells = cellsOf(word)
    if (row.text.length > 0) {
      if (cells + 1 + wordCells > width) close()
      else {
        row.text += " "
        row.from.push(gap)
        cells += 1
      }
    }
    row.text += word
    for (let index = start; index < at; index++) row.from.push(index)
    cells += wordCells
  }
  if (row.text.length > 0 || laid.length === 0) laid.push(row)

  const lineOf = lineCounter(text, line)
  const end = line + countNewlines(text)
  const starts = laid.map((each, index) => (each.from.length > 0 ? lineOf(each.from[0]!) : index === 0 ? line : -1))
  for (let index = 1; index < starts.length; index++) if (starts[index] === -1) starts[index] = starts[index - 1]!

  return laid.map((each, index) => {
    const sourceLine = starts[index]!
    // The lines whose first word did not open a row belong to the row they ended up in.
    const lastLine = (index + 1 < laid.length ? starts[index + 1]! : end + 1) - 1
    return {
      text: each.text,
      sourceLine,
      spans: content.spans.flatMap(([from, to, capture]) => {
        const first = firstAtOrAfter(each.from, from)
        const last = firstAtOrAfter(each.from, to)
        return last > first ? [[first, last, capture] as const] : []
      }),
      ...(lastLine > sourceLine ? { lastLine } : {}),
    }
  })
}

function lineCounter(text: string, firstLine: number): (offset: number) => number {
  const newlines: number[] = []
  for (let index = 0; index < text.length; index++) if (text[index] === "\n") newlines.push(index)
  return (offset) => firstLine + firstAtOrAfter(newlines, offset)
}

/** The index of the first entry of an ascending list that is `value` or more. */
function firstAtOrAfter(sorted: readonly number[], value: number): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sorted[middle]! < value) low = middle + 1
    else high = middle
  }
  return low
}

function prefixRows(rows: readonly RenderedRow[], prefix: string, capture?: string): RenderedRow[] {
  return rows.map((row) => {
    // An indent before nothing is trailing whitespace: the cursor would land past the end of a blank row.
    const own = row.text === "" && prefix.trim() === "" ? "" : prefix
    const shifted = row.spans.map(([from, to, name]) => [from + own.length, to + own.length, name] as const)
    // No `code`: its parse is in the block's columns, which the prefix has moved.
    return {
      text: own + row.text,
      sourceLine: row.sourceLine,
      spans: capture && own ? [[0, own.length, capture] as const, ...shifted] : shifted,
      ...(row.part !== undefined ? { part: row.part } : {}),
      ...(row.lastLine !== undefined ? { lastLine: row.lastLine } : {}),
      ...(row.shade ? { shade: row.shade } : {}),
    }
  })
}

function rawLines(raw: string): string[] {
  return raw.replace(/\n+$/, "").split("\n")
}

function countNewlines(text: string): number {
  let count = 0
  for (const char of text) if (char === "\n") count++
  return count
}
