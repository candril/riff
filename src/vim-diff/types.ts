/**
 * Types for the vim-diff module
 */

import type { CaptureSpan } from "../diff-rows/segments"
import type { StructuralFile } from "../features/structural-diff/hunks"

/**
 * Type of line in a diff
 */
export type DiffLineType =
  | "file-header" // File separator header (all-files view)
  | "hunk-header" // @@ -1,3 +1,4 @@ (legacy, being phased out)
  | "divider" // Subtle divider between chunks (replaces hunk-header)
  | "context" // Unchanged line (space prefix)
  | "addition" // Added line (+ prefix)
  | "deletion" // Removed line (- prefix)
  | "no-newline" // \ No newline at end of file
  | "spacing" // Empty line between files (all-files view)
  | "ghost" // A line a pending edit would write, not in the file yet (spec 122)

/**
 * Information about a hunk header
 */
export interface HunkInfo {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
}

/**
 * Represents a single line in the parsed diff
 */
export interface DiffLine {
  /** 0-indexed position in rendered output */
  visualIndex: number
  /** Type of this line */
  type: DiffLineType
  /** The actual text content (without +/- prefix for content lines) */
  content: string
  /** Original line from diff (with +/- prefix) */
  rawLine: string
  /** What the file actually says, when `content` is a display transform
   *  (an aligned markdown table). Yank and anything else that means the
   *  text rather than its columns reads this first. */
  sourceContent?: string

  /** Line number in old file (undefined for headers/hunks/additions) */
  oldLineNum?: number
  /** Line number in new file (undefined for headers/hunks/deletions) */
  newLineNum?: number

  /** Revealed by expanding a collapsed region, so it sits outside every
   *  hunk. GitHub can't resolve a comment anchor here — verified against the
   *  API, which answers 422 "line could not be resolved". */
  expanded?: boolean

  /** A row of difftastic's diff rather than git's (spec 120). */
  structural?: true
  /** The tokens difftastic says changed on this line, as columns. */
  structuralSpans?: { startCol: number; endCol: number }[]
  /** A line difftastic says changed: drawn untinted, its changed tokens and its gutter carrying the change, as difftastic draws it. */
  structuralChange?: true

  /** Which file this belongs to (for all-files view) */
  fileIndex?: number
  /** Filename (for headers and content tracking) */
  filename?: string

  /** Hunk information (only for hunk-header type) */
  hunkInfo?: HunkInfo
  
  /** Divider key for expansion (only for divider type) */
  dividerKey?: string
  
  /** Whether this file is collapsed (only for file-header type in all-files mode) */
  isCollapsed?: boolean
  
  /** Hunk key for collapse/expand (only for hunk-header type) */
  hunkKey?: string
  
  /** Number of lines in this hunk (for collapsed display) */
  hunkLineCount?: number

  /** This row stands for a folded fenced block (spec 073). */
  blockFoldId?: string

  /** A markdown file drawn rendered rather than as its diff (spec 111):
   *  its rows, and its header in all-files mode. */
  rendered?: true
  /** Capture spans in the rendered text's columns, which the file's own
   *  parse cannot give: its columns are the source's. */
  renderedSpans?: readonly CaptureSpan[]
  /** The fenced block this row is code from, parsed as its own language
   *  because the file's markdown parse sees it only as raw text. */
  renderedCode?: RenderedCode
  /** Which of the rows drawn from one source line this is, when a line
   *  draws several: a diagram does, and its rows still need keys of their own. */
  renderedPart?: number
  /** The last source line the row stands for, when it stands for a block. */
  renderedLastLine?: number
  /** The row's background runs the pane's width: a code block's rows. */
  renderedShade?: "code"

  /** What the line is in the diff it contains, for a `.diff` or `.patch`
   *  file read nested (spec 116). `type` stays the outer diff's. */
  inner?: InnerLineType
  /** What the review did to a nested line, in a modified file only: in an
   *  added or deleted one every line would say the same. */
  outerChange?: "addition" | "deletion"
  /** A nested file's header, read nested (spec 116). */
  nested?: true
  /** The added `X.diff` this deleted `X` is drawn against (spec 116): on a
   *  row, the file its `newLineNum` counts in; on the header, the pairing. */
  pairedFile?: string
  /** What the inner diff calls its new side, on a paired file's header. */
  pairedLabel?: string

  /** The pending edit a ghost row is a new line of (spec 122). */
  editId?: string
  /** Which of the edit's new lines a ghost row is, from 0. */
  ghostPart?: number
  /** The row of the file's own line a ghost row hangs off, which `c`, `A`
   *  and `gb` act on in its place: the line above it, or the file's first
   *  line for an edit inserted at the top. */
  ghostAnchor?: number
  /** Where the first ghost row's `moved :a → :b` note starts in its content (spec 122, P2). */
  ghostNoteAt?: number
}

/** What a line of a nested file is in the diff it contains (spec 116). */
export type InnerLineType = "context" | "addition" | "deletion" | "old-header" | "new-header" | "meta"

/** A row of a fenced code block, and the block it is parsed with (spec 111). */
export interface RenderedCode {
  filetype: string
  /** The block's content lines, each ended by a newline. */
  block: string
  /** 0-based row within the block. */
  at: number
}

/** One row of a rendered markdown file, as the mapping needs it (spec 111). */
export interface RenderedLine {
  text: string
  /** 1-based line of the new version the row was rendered from. */
  sourceLine: number
  spans: readonly CaptureSpan[]
  code?: RenderedCode
  part?: number
  lastLine?: number
  shade?: "code"
}

/**
 * Anchor point for a comment
 */
export interface CommentAnchor {
  filename: string
  line: number
  side: "LEFT" | "RIGHT"
  /** riff has the line; GitHub cannot anchor to it — file mode, or context
   *  expanded outside every hunk. A comment written here is a note, and no
   *  publish path will take it (spec 085). */
  note: boolean
}

/**
 * Result of a search operation
 */
export interface SearchMatch {
  line: number
  col: number
  length: number
}

/**
 * Vim editing mode
 */
export type VimMode = "normal" | "visual" | "visual-line"

/** What a handler that moved the cursor asks of the diff on screen: draw it where the state now has it. */
export interface CursorView {
  updateCursor(state: VimCursorState): void
}

/**
 * State of the vim cursor and navigation
 */
export interface VimCursorState {
  /** 0-indexed visual line */
  line: number
  /** 0-indexed column (for horizontal motions) */
  col: number

  /** Current mode */
  mode: VimMode

  /** Line where v or V was pressed. Set in both visual modes, so anything
   *  that only needs the line span of a selection reads it directly. */
  selectionAnchor: number | null

  /** Column where v was pressed. Charwise mode only; read through
   *  `getCharSelection`. */
  selectionAnchorCol: number | null

  /** Jump list for Ctrl-o/Ctrl-i */
  jumpList: number[]
  /** Current position in jump list */
  jumpIndex: number

  /** Last search pattern */
  lastSearch: string | null
  /** Direction of last search */
  searchDirection: "forward" | "backward"

  /** Desired column for vertical movement (column memory) */
  desiredCol: number | null

  /** Pending text object: `i` or `a` was pressed in visual mode and the
   *  object key has yet to arrive. */
  pendingTextObject: { scope: "i" | "a" } | null

  /** Pending character for f/F/t/T motions */
  pendingFindChar: {
    type: "f" | "F" | "t" | "T"
  } | null

  /** Last f/F/t/T motion for ; and , repeat */
  lastFindChar: {
    type: "f" | "F" | "t" | "T"
    char: string
  } | null
}

/**
 * Options for creating a DiffLineMapping with expansion support
 */
export interface DiffLineMappingOptions {
  /** Set of expanded divider keys ("filename:hunkIndex") */
  expandedDividers?: ReadonlySet<string>
  /** Map of filename -> full file content (new version) */
  fileContents?: Map<string, string>
  /** Set of collapsed file names (for all-files mode) */
  collapsedFiles?: ReadonlySet<string>
  /** Pad markdown table cells onto a shared grid (display only). */
  alignMarkdownTables?: boolean
  /** Ids of folded fenced blocks (spec 073). */
  collapsedBlocks?: ReadonlySet<string>
  /** Filenames the all-files view is restricted to, or undefined for all of
   *  them. Set from the file-tree filter so the diff lists what the tree
   *  lists. Indices into `files` stay untouched — only rows are dropped. */
  visibleFiles?: ReadonlySet<string>
  /** Every content row stands outside a diff, because there is no diff —
   *  file mode (spec 084). Read as `expanded`, which is already how riff
   *  says "no anchor to give GitHub". */
  outsideDiff?: boolean
  /** Files drawn rendered in place of their hunks, with their rows (spec 111). */
  renderedFiles?: ReadonlyMap<string, readonly RenderedLine[]>
  /** `.diff` and `.patch` files, and deleted files paired with one, shown
   *  as their plain diff rather than read nested (spec 116). */
  rawNestedFiles?: ReadonlySet<string>
  /** Files drawn as difftastic aligns them, in place of git's hunks (spec 120). */
  structuralFiles?: ReadonlyMap<string, StructuralFile>
  /** Pending edits' new lines, drawn as ghost rows below the line each follows (spec 122). */
  ghostEdits?: ReadonlyMap<string, readonly GhostEdit[]>
}

/** What the mapping needs of a pending edit to draw its new lines (spec 122). */
export interface GhostEdit {
  id: string
  /** The new-side line the rows go below; 0 puts them above the file's first line. */
  below: number
  lines: readonly string[]
  /** `moved :a → :b`, drawn after the first row's text, for an edit drift found elsewhere. */
  note?: string
}
