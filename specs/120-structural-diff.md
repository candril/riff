# The Diff Difftastic Sees

**Status**: In Progress

**Not built**: the file header's marker; a context row's old side shows the new text; divider keys shared with git's rows; P2 and P3

## Description

Git's diff is a diff of lines. Wrap a block in `try` and every line of it is
a deletion and an addition, though not one token in it changed; add a
parameter and the whole signature is red and green. The reader does the
structural diff in their head, row by row. difftastic does it for them: it
parses both versions, matches the trees, and reports the tokens that are
new. A reindent is no change, a moved brace is one, and what is left to read
is what was written.

Spec [032](./032-diff-strategies.md) kept difftastic out of the row model
because its rows would "no longer map onto" the diff GitHub computed. That
holds for row positions and not for what a comment is made of. A review
comment is a path, a line number and a side; riff's anchors are already a
line number and a side (`anchorOf`, `getCommentAnchor`), never a position in
the diff. difftastic's rows carry both line numbers, so every row it draws
has exactly the numbers a comment needs. What GitHub adds on top is one
rule — the line must sit inside one of *its* hunks on that side — and that
is a range check against git's hunks, which riff has anyway.

So the rows come from difftastic, where it can answer for a file, and git's
hunks decide only what can be published.

## Out of Scope

- Building or vendoring a structural differ. difftastic is an external
  binary, probed like `delta` and `nvim` are for `gd`.
- Files difftastic has no parser for. Its textual fallback reports every
  token of a changed line as changed, which is worse than git's rows with
  spec [096](./096-word-diff.md)'s word spans. Markdown is one of them.
- Moving GitHub's comments to where difftastic would have put them. A thread
  sits on its line number and side, as now; only the row that number is on
  changes.
- Commenting on rows GitHub cannot anchor. They become notes, as expanded
  context does (spec [085](./085-comments-on-files.md)); no fallback anchor
  is guessed.
- Three-way and merge views.

## Capabilities

### P1 — difftastic's rows, per file

- **A file difftastic can parse is shown as difftastic aligns it.** Each row
  is a pair of an old line and a new line, either side possibly absent. A
  pair with no changed tokens is context, though its whitespace differs; a
  pair with changes is a changed pair whose changed tokens are painted; a
  side alone is an addition or a deletion.
- **Only the changed tokens are painted**, in the place spec 096's spans
  take, with the same layering: syntax colours underneath, search on top.
- **Everything else is git's.** A file difftastic answers `Text` for, one it
  gives up on (`DFT_GRAPH_LIMIT`, `DFT_BYTE_LIMIT`), a missing `difft`, a
  failed run or output that does not parse: git's rows, word spans and all,
  and nothing is said about it beyond the file's marker below.
- **The file says which diff it is.** The file header carries a quiet marker
  on difftastic's files, so a reader comparing with GitHub's page knows why
  a reindent is not there.
- **Unchanged regions fold** as they do now: rows more than the context
  width away from any change collapse into a divider, and expanding it shows
  the lines — which are already in hand, since difftastic aligns the whole
  file.
- **Comments anchor by number, unchanged.** A row's halves carry their true
  `oldLineNum` and `newLineNum`, the side is the pane in split and the
  row's own in unified (the new side for context, as now), and everything
  keyed on them — local comments in `.riff/`, threads from GitHub, marks,
  permalinks, the jumplist — finds its row the way it does today.
- **A line outside git's hunks is a note.** `note` on the anchor is true
  where the anchor's number lies outside every git hunk on its side, not
  only where the line was expanded. Commenting there writes a note and says
  so, as expanded context does today.
- **Split view first.** Alignment is what split view shows; unified gets the
  same rows, drawn one line per half, in the same change only if it costs
  nothing more.
- **Off by default**, on with `[diff] structural = true` in the config.

### P2

- **A key toggles the file between difftastic and git**, keeping the
  cursor's line through `findAnchor`, as `\` keeps it across split and
  unified. The escape hatch when the reader wants to see what GitHub shows.
- **PR mode.** Both versions are fetched for the file's colours already
  (spec [080](./080-highlight-from-the-file.md)); difftastic runs on them
  once they land.
- **`]c` and `[c` move between difftastic's chunks** on its files, so a
  reindented block is not a stop.

### P3

- **A gutter mark on rows that would be notes**, so the reader knows before
  pressing `c`.
- **The thread panel says when a GitHub thread sits on a row difftastic
  calls unchanged** — a comment on a reindented line, which on GitHub is an
  addition.

## Technical Notes

### What difftastic emits

`DFT_UNSTABLE=yes difft --display json OLD NEW`, measured on difftastic
0.69.0:

```json
{ "language": "TypeScript", "path": "new.ts", "status": "changed",
  "aligned_lines": [[0,0], [null,1], [1,2], [2,3], …],
  "chunks": [[ { "lhs": { "line_number": 0, "changes": [] },
                 "rhs": { "line_number": 0, "changes": [
                   { "start": 24, "end": 25, "content": ",", "highlight": "normal" }, … ] } } ]] }
```

- **`aligned_lines` is the row model.** Every line of both files, in order,
  as 0-based `[old, new]` with `null` for an absent side. Spec 032 was
  written against the chunks alone, which is why it saw only spans; the
  alignment is what makes difftastic's rows a whole diff.
- **`chunks` say which rows changed** and which tokens in them, as UTF-8
  byte offsets into the line. A row of `aligned_lines` in no chunk is
  unchanged. The offsets need converting to the JS string offsets
  `onHighlight` takes (spec 032 has the example, spec
  [082](./082-emoji.md) the inputs).
- **`status`** is `changed`, `unchanged`, `created` or `deleted`. A created
  or deleted file carries no alignment and stays git's — nothing is
  structural about one side.
- **`language: "Text"`** is the fallback signal, whether for want of a
  parser or because a limit was hit.
- **The format is unstable** and says so. The parser is tolerant — anything
  missing or malformed is git's rows — and pinned against a recorded
  fixture, so a difftastic upgrade that changes the shape fails a test
  rather than a review.

Cost, on riff's own history (40 changes back to now): 130ms and 86KB for
`src/app.ts` (1580 → 1703 lines, 28 chunks), 60ms and 58KB for
`src/state.ts`. The JSON is dominated by `aligned_lines`, which is linear in
the file. Per file, off the render path, as it comes into view.

### The worked example

Adding a parameter and wrapping a body in `try`:

| | git | difftastic |
|---|---|---|
| changed old lines | 4 | 1 (`null` → `undefined`) |
| changed new lines | 8 | 6, of which 4 are only `try {`, `} catch (e) {`, `log(e)`, `}` |
| reindented lines | deletion + addition | context, old 1–4 against new 2–5 |

Every one of difftastic's rows is inside git's single hunk, so every one is
commentable: a comment on the reindented `const reply` row goes to new line
3, `RIGHT`, which GitHub has as an addition.

### Which rows GitHub can anchor

Spec [048](./048-comment-anchor-limits.md) measured it: added, deleted and
unchanged lines *inside a hunk* anchor; anything outside every hunk does
not. difftastic changes which rows exist and how they pair, never a line's
number or side, so the test is per anchor, not per row:

- `RIGHT`, line *n*: inside some hunk's new range.
- `LEFT`, line *n*: inside some hunk's old range.

Where difftastic's rows can leave that: identical code it reports as moved,
far from any textual change, and expanded context. Both are notes.

To verify before building: 048 measured unchanged lines inside a hunk on
the default side; a `LEFT` comment on a context line inside a hunk is
assumed to anchor and needs the same check against a live PR.

### Where it plugs in

- **Rows.** `buildRows` pairs git's lines positionally through `pairLines`.
  A difftastic file builds its `DiffLine`s from the two versions and the
  alignment instead, emitting each changed pair as a deletion and an
  addition with explicit pairing rather than leaving the pairing to
  position. The rest of the row machinery — wrap, sticky headers, overlays,
  the cursor — reads rows and does not care where they came from.
- **Folds.** The dividers and `expandedDividers` are keyed on git's hunks
  today. A difftastic file's dividers come from its chunks plus context; the
  key needs the source in it, so expanding under one diff does not open a
  region under the other.
- **Notes.** `getCommentAnchor` in `src/vim-diff/line-mapping.ts` sets
  `note` from `line.expanded` or file mode. It gains a third reason: the
  number outside git's hunks on that side. The hunks are parsed already;
  they are kept per file as ranges.
- **Spans.** `computeWordDiff` in `src/vim-diff/word-diff.ts` produces the
  spans for git's files; a difftastic file supplies its own from the chunks,
  and the layering in `onHighlight` is unchanged.
- **Running it.** `FileVersions` (`src/vim-diff/file-parses.ts`) holds both
  versions and already runs an async parse per side; difftastic is a third
  producer on the same two texts, written to temp files the way
  `writeSnapshotFile` does for `gd`. Until it lands the file shows git's
  rows; when it does, the mapping is rebuilt and the cursor is put back with
  `findAnchor`, which already finds a line across a change of rows.
