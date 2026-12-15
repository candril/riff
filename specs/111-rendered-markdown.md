# Rendered Markdown

**Status**: In Progress

**Not built**: followable links, remembering the toggle for the review,
`Tab` for the old version, P2, P3

## Description

A markdown file in a review is read twice: once as source, to see what
changed, and once as the reader will see it, to judge whether it reads
well. riff already renders the pieces that are unreadable as source — tables
line up at display time ([053](./053-markdown-tables.md)) and `gl` draws a
mermaid block ([058](./058-mermaid-diagrams.md)) — but a whole document, a
README or a spec, is still reviewed as raw text.

`gR` on a markdown file shows it rendered in place of its diff: headings,
emphasis, lists and task lists, quotes, aligned tables, highlighted code
blocks, mermaid diagrams drawn inline, links. It is the same file, not a
preview window: every rendered block knows the source lines it came from,
so the cursor, comments, marks and jumps keep landing on real lines.

Tools like glow render markdown well in a terminal, but they print ANSI
with no way back to the source line, and they leave mermaid as a code
block. riff renders it itself, from the parser the PR description and
the chat already use.

The aim is GitHub's rendering within a terminal's limits: one font size,
so hierarchy comes from weight, colour, rules and space; no boxes
([106](./106-borderless-ui.md)), so a code block and inline code are
shades.

## Out of Scope

- **Editing.** The rendered view is read-only, like the diff.
- **HTML in markdown** beyond what the existing renderer already handles.
- **A separate preview window or pane.** The rendered file takes the diff's
  place for that file, and `gR` again brings the diff back.

## Capabilities

### P1 - The rendered file

- **`riff --render <file>`** opens a single markdown path (`.md`,
  `.markdown`, `.mdx`) rendered from the first view, including absolute
  paths. Only that file starts rendered; `gR` returns to source. Without
  the flag the source opens as usual. The flag has no effect on directories,
  non-markdown files, PRs or revision targets. Empty or unreadable files
  keep their ordinary file-mode view.
- **`gR` toggles a markdown file** (`.md`, `.markdown`, `.mdx`) between its
  diff and its rendered new version, in single-file and all-files mode,
  per file. The file header says "rendered". The toggle is remembered for
  the review. In the side-by-side view the rendered file fills the new
  half; the old half stays empty.
- **What renders:**
  - headings, bold in the theme's heading colours: the first level on a
    heavy rule as wide as the text, the second on a light one, the rest
    bold alone
  - bold, italic, strikethrough; inline code as a pill of `surface0`
  - bullet lists with a marker per level (`•`, `◦`, `▪`, then round
    again), numbered and task lists; whatever is in an item hangs under
    its text
  - block quotes behind a bar, dimmed; rules as wide as the text
  - tables without their pipes: columns set apart by space, the header
    bold over a rule per column, cells aligned as the delimiter row says
  - fenced code blocks highlighted by their language, shaded `surface0`
    as the inline code pill is, across the pane from the opening fence,
    which names the language, to the closing one
  - mermaid blocks drawn with 058's renderer, falling back to the source
    block when a diagram type isn't supported
  - links shown as their text, underlined, followable as 057 does; an
    image as `▣` and its alt text
- **Blocks are set apart** by a blank row whether or not the source left a
  blank line between them, as GitHub's margins do. The source's own blank
  lines are kept.
- **Prose is reflowed** to the pane: a paragraph, a list item or a quote
  fills the width it has, whatever lines the source broke it over, and its
  continuation rows stay under its text. The width is the pane's less the
  gutter, at most 100 cells, and follows a resize, the tree, the panels
  and the split toggle. A hard break still ends a row; a word wider than
  the row keeps a row to itself. Code blocks, tables and diagrams keep
  their lines and sidescroll.
- **Rows keep a source line.** Every rendered row sits on a line of the
  source, so `j`/`k`, search, flash, marks, `%`, the jumplist and `C`
  (comment) all work, and a comment made on a rendered row anchors to
  that line. A reflowed row sits on the line its first word came from. A
  row that exists only in rendering (a heading's rule, the blank row
  between packed blocks, a drawn diagram's row) sits on the line of the
  block it belongs to. Rows sharing a line are numbered once in the
  gutter. A source line whose words all ended up on a row that started
  earlier has no row of its own while the file is rendered: that row
  stands for it, and a jump to the line lands there. A table's rows and a
  code block's lines, fences included, are one row each. A rendered row
  outside the diff's hunks takes a note as an expanded line does
  ([085](./085-comments-on-files.md)).
- **`Tab` shows the old version** rendered the same way, as `gl` does, for a
  file that existed before.

### P2 - The rendered diff

- **Blocks carry the change:** a paragraph, list item, table row or code
  block that was added or changed gets the added tint, a removed one shows
  in the old version with the removed tint, and unchanged blocks stay
  neutral. A reviewer reads the document as it will be read and still sees
  what moved.

### P3 - Later

- **Images** inline where the terminal supports them ([021](./021-image-support.md)).
- **Folding by heading** (`za` on a heading folds its section).
- **A heading outline** in the file picker or a peek, to jump between sections.

## Technical Notes

- Parse with the markdown parser riff already uses for the PR description
  and the chat, and keep each block's source line range. The rendered rows
  are a row list like the diff's, so the windowed view, cursor and overlays
  apply unchanged.
- The rows are built for one width (`renderMarkdown(source, width)`), so
  the mapping is rebuilt when the pane's width changes; the cursor stays on
  its source line. The view's own wrap and sidescroll still apply to a row
  wider than the pane.
- The PR description, the thread panel and the chat are drawn by OpenTUI's
  markdown renderable, not by this renderer; they share the inline-code
  pill through their syntax styles and nothing else.
- Diagrams reuse the mermaid renderer from 058.
- Code blocks are highlighted through the same tree-sitter path as the diff.
- Rendering happens per file on demand and is cached per file version and
  width.
