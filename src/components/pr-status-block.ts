import { cleanBodyPreview } from "./pr-info-format"

/**
 * The status quote some repos open an agent-written PR with (isomorph's
 * `.github/pull-request-status.md`):
 *
 *   > 🟡 **Medium risk** · 🟣 **Decide**
 *   > Why this risk.
 *   > What the reviewer should do. <small>[ⓘ](…)</small>
 *
 *   ---
 *
 * It is written as a quote so chat and mail previews show it; in the panel it
 * is metadata about the PR, not part of what the PR says, so it is lifted out
 * of the description and drawn beside the author and branches.
 */
export interface StatusTag {
  glyph: string
  label: string
}

export interface PrStatusBlock {
  tags: StatusTag[]
  /** The quote's prose lines, as plain text. */
  lines: string[]
}

const TAG = /^(\S+)\s+\*\*([^*]+)\*\*$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/

function parseTags(line: string): StatusTag[] | null {
  const tags: StatusTag[] = []
  for (const part of line.split("·")) {
    const match = TAG.exec(part.trim())
    if (!match) return null
    tags.push({ glyph: match[1]!, label: match[2]!.trim() })
  }
  // Only a quote that opens on a risk is the status block; any other quote is the author's own.
  return /\brisk$/i.test(tags[0]!.label) ? tags : null
}

export function splitStatusBlock(body: string): { status: PrStatusBlock | null; rest: string } {
  const lines = body.replace(/\r\n/g, "\n").split("\n")
  let at = 0
  while (at < lines.length && !lines[at]!.trim()) at++

  const quoted: string[] = []
  while (at < lines.length && /^\s*>/.test(lines[at]!)) quoted.push(lines[at++]!.replace(/^\s*>\s?/, ""))

  const tags = quoted.length > 0 ? parseTags(quoted[0]!.trim()) : null
  if (!tags) return { status: null, rest: body }

  while (at < lines.length && !lines[at]!.trim()) at++
  if (at < lines.length && RULE.test(lines[at]!)) at++
  while (at < lines.length && !lines[at]!.trim()) at++

  return {
    status: {
      tags,
      lines: quoted
        .slice(1)
        .map((line) => cleanBodyPreview(line.replace(/<small>[\s\S]*?<\/small>/gi, "").replace(/\*\*|__/g, "")))
        .filter(Boolean),
    },
    rest: lines.slice(at).join("\n"),
  }
}
