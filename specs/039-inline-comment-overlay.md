## Inline Comment Overlay — Actionable Thread View & PR Conversation

**Status**: Done — built as the `Ctrl-t` side panel; the `gC` PR conversation overlay and the `+` reaction row were dropped ([042](./042-comment-reactions.md), [044](./044-comments-picker.md))

## Description

Replace the Tab-toggled comments-view panel with a single, context-preserving
overlay that is opened with `Enter` on a commented line (or `c` on any line to
compose). The overlay docks near the line in the diff (LSP-hover style) so the
underlying code stays visible, and it becomes the one surface where every
comment action happens: read, reply, edit, delete, resolve, react, submit.

A parallel chord `gC` opens a centered **conversation overlay** for PR-level
discussion (issue comments + review bodies), with the same interaction model
sans line anchoring.

This supersedes the day-to-day use of the comments-view panel introduced in
spec 010; that panel is retired.

## Motivation

- The existing `Tab` comments-view panel replaces the diff — users lose
  spatial context and have to rebuild it when jumping back.
- The current thread-preview modal (opened with `Enter`) preserves context
  beautifully, but is read-only — forcing users to round-trip through the
  Tab panel for every action.
- Unifying on the overlay eliminates a whole mode, removes a mental model,
  and keeps the cursor anchored to the code throughout review.

## As built

- **A column, not an overlay.** The panel docks as the last column of the
  content row, beside the diff, rather than over it near the line
  (rktwxkwu, utlwqunx). The diff pane narrows to make room, so split view
  falls back to unified below 120 columns while the panel is open; where
  the panel and the file tree cannot both fit, the panel gives up columns
  rather than draw over the tree.
- **The composer's keys are in `g?`**, under "Comment composer". While
  composing, the panel's hint row is not drawn and its row goes to the
  threads; in view mode the hint row stays, at the panel's foot whether
  the panel has threads or none.
- **The hint row never cuts a hint short.** A focused panel has more keys
  than its row holds, so the row shows the hints that fit whole, in their
  order, and ends with `g? more`; at 48 columns that is `n new  j/k nav
  za fold  r reply  g? more`.
- **The header counts threads, not comments**: `2 open · 3 resolved`, the
  resolved part left out when there are none. The PR's conversation is in
  neither count; a panel holding only that counts its comments.
- **The composer sits at the panel's foot**, even with no threads, so its
  mention or emoji picker opens above it inside the panel. Where the panel
  is too short for the whole list, the picker shows the rows around its
  selection, so what Tab inserts is always in view. Its room is what the
  composer leaves below the header in the frame being drawn, from the
  screen's height and the draft, so a draft that grows or a resize does not
  let the picker cover the header.
- **Borderless on `mantle`** against the diff's `base`, with the composer
  and the selected picker row on `surface0`
  ([106](./106-borderless-ui.md)). Focus shows in the header title's
  colour. There is no scrollbar: the viewport's top and bottom edge rows
  say `↑ N` and `↓ N more` for the threads above and below the window.
  `↓ N more` counts only threads still to come: those past the window and
  those whose header lies at or under the bottom edge row. A thread whose
  header is on screen is not counted however much of it the edge clips;
  when nothing else follows, that edge row shows a bare `↓`.
- **A thread has no row of its own.** It starts on its first comment's
  author row, which says the thread's line in a gutter at the left: `:14`,
  or `:10-14` for a range. The gutter is as wide as the file's widest line
  and two columns more, measured over every thread of the file, so all of
  a file's comments, first ones and replies alike, start in one column
  whichever page is shown. A reply is not indented: a blank row and its
  author row part it from the comment above. The PR's conversation is on no line and
  has no gutter.
- **A comment is who, then what**: its author's name without the `@`
  (`you` for one written here) with its age at the right edge, and under
  that what was said, a row for each image and one for its reactions.
  Beside the name it says in words only what is out of the ordinary:
  `✓ resolved` or `⊘ outdated` on a thread's first comment, `◌ local` or
  `◌ pending` while GitHub does not have the comment, `edited`, `editing`.
  A comment that is unseen ([069](./069-visit-watermark.md)) has a `●`
  before its age.
- **A few colours, each for one thing.** Most of the panel is grey by
  weight: what is said in `text`, file names in `text` and bold, ages and
  directories in `overlay0`. Colour says:
  - *who*: each author is named in a colour of their own, picked from
    their login out of eight (blue, mauve, peach, teal, pink, sapphire,
    flamingo, lavender), so the same author has the same colour in every
    row, on the shelf, and in the composer's label and quote. The viewer
    is always green: a comment written here, and their own login once
    riff knows it. Two authors can share a colour; their names still
    differ.
  - *where*: a thread's line in lavender, as the diff's cursor line
    number, but not bold.
  - *what is out of the ordinary*: `⊘ outdated` in peach, `◌ local` and
    `◌ pending` in yellow, the `✓` of what is resolved and an approving
    review in green, a review that requests changes in red; `edited`,
    `editing` and a review that only commented stay `overlay1`.
  - *unseen*: the blue dot the tree and the feed mark the same thing with.

  The highlight is `surface0` under the highlighted comment, with its
  caret in blue. Red, yellow and green are no author's colour, since they
  mean something.
- **A folded thread is one row** and a navigable item: its line, who
  started it, the start of its first comment cut with `…` to the row, and
  at the right edge `+N` for the replies the fold hides and the unseen
  mark. A resolved thread folded this way is `overlay0` but for its
  author's name, which keeps its colour.
- **The all-files panel groups threads under file headers**: the path, its
  directories cut from the left where the row is narrow, and at the right
  edge `N open` in `subtext0` and `M ✓` in green. The PR's conversation
  has a header of its own.
- **A file's resolved threads are shelved under its open ones**, behind one
  row in `overlay0` with its `✓` in green, `▸ ✓ 3 resolved`, that is a
  single stop for `j`/`k`.
  `za` or Enter on it opens it (`▾`) to its threads, folded to a row each
  in line order with no blank row between, and closes it again with the
  highlight on its row; `za` on one of those rows opens that thread in full. The keys that
  act on a comment do nothing on the shelf's row, the diff cursor does not
  follow the highlight onto it and no line is lit for it. A shelf opens by
  itself for a resolved thread the reader asks for: Enter on its line in
  the diff, the comments picker, the feed, a link to it. `x` on an open
  thread sends it to the shelf and leaves the highlight at its index, on
  what comes next; `x` on a thread the shelf lists brings it back among the
  open ones, and the highlight goes with it. Shelves close when the panel
  does, and `H` hides them with everything else that is closed.
- **A reply's composer says what it answers**: its label names the thread
  by who started it and where, `↳ alice's thread · greet.ts:10` (`your
  thread` for one written here), over one row quoting the thread's last
  comment, cut at the composer's edge; the panel's header reads `Replying`.
  A reply joins the thread whichever of its comments `r` was pressed on, so
  while it is written the thread is what is marked: every row of it is on
  `surface0`, with the caret once on its first comment. While a reply or
  an edit is written, every thread it is not written in is dimmed to
  `overlay0`, bodies and every colour included: all but the answered
  thread for a reply,
  all but the edited comment's thread for an edit. A new comment is
  written in no thread: it dims none, and the list stays as it was, the
  highlight included.
- **One rhythm.** One blank row stands over every comment, a reply as
  much as a thread's first, and between a file's header and its first
  thread; two part a file's header from the file above, so a header reads
  with what is under it. Only the folded rows a shelf lists have none
  between them. A thread is told from a reply by the line in its gutter,
  not by more space. The highlight, the focus and the composer change
  shades and nothing else: no row's height and no blank row depends on
  them, so nothing moves when they change. The highlighted comment's
  shade stops at its own rows; a thread marked whole while it is answered
  is one block, the blank rows between its comments included.
- **The panel turns a page at a time.** The threads and shelves are dealt
  into pages, each as many as fit the panel's viewport by their estimated
  height, and the panel shows the page the highlight is on. Moving the
  highlight within a page moves nothing else: every row stays where it
  is. Stepping past a page's last thread turns to the next page, which
  that thread heads, so where the reader came from is still in view; going
  back up shows the same pages. A thread taller than the panel is a page
  of its own, and the last page starts as far up as still fits, so the
  list ends at the panel's foot. While composing, the composer's rows
  come off the viewport first: its padding and label, a reply's quote row, and its textarea's lines for
  the draft, wrapped by word to its width as the textarea wraps them, up
  to the twelve rows the textarea grows to.
  Ctrl-d / Ctrl-u move by half a page of drawn rows, and guess the rows of
  entries outside the window from their text wrapped to the panel's width.
- **A Solid island handed a model**: `src/app/thread-panel.tsx` mounts
  `ThreadPanelView`, drawn from `thread-panel-model.ts`, with the mention
  and emoji pickers as `ThreadPanelPicker`; the keys stay in
  `src/features/inline-comment-overlay`. The mention picker's model, view,
  keys and insertion (`components/at-picker.ts`, `AtPickerView.tsx`,
  `app/at-picker-keys.ts`, `app/textarea-range.ts`) are shared with the
  chat input's `@` references ([102](./102-agent-chat.md)).

## Out of Scope

- Virtual-text inline comment previews in the diff itself (spec 013 — still
  draft; orthogonal).
- Suggested-changes (GitHub's ```suggestion blocks) rendering/apply.
- Keyboard-driven multi-select of reactions.
- Persistence/backfill of reaction state from before sync.

## Capabilities

### P1 — MVP

#### Inline thread overlay

- `Enter` on a line with existing comments opens a **docked overlay** anchored
  near that line (above or below depending on available space). The diff line
  remains visible.
- `c` on any line (commented or not) opens the same overlay in **compose
  mode** with the input focused.
- Overlay displays all comments in the thread (root + replies) vertically,
  with inline reaction summary per comment.
- Navigation inside the overlay:
  - `j` / `k` — move highlight between comments in the thread; the diff
    cursor follows to the highlighted comment's line
  - The highlighted thread's lines, its whole range for a multi-line
    comment, have their gutter lit in the diff (`surface1`, the number in
    `text`) while the panel is open, so the code under discussion shows
    while focus sits in the panel and the diff draws no cursor block
  - `Enter` — go to the code: the diff takes focus on the highlighted
    comment's line and the panel stays open. `za` folds a thread
  - On a PR the all-files panel lists the PR's conversation first
    ([119](./119-conversation-in-thread-panel.md))
  - `Ctrl-d` / `Ctrl-u` — half the panel's height in drawn rows, to the
    comment holding that row (at least one); `gg` / `G` — first / last comment
  - `Ctrl-n` / `Ctrl-p` — close this overlay and open the next/previous
    thread in the PR (cursor follows)
  - `Esc` — close
- Actions (highlighted comment):
  - `r` — reply inline (focus drops into the input area at the bottom)
  - `R` — reply via `$EDITOR` (escape hatch for long-form)
  - `e` — edit highlighted comment (if yours); opens inline input prefilled
  - `E` — edit via `$EDITOR`
  - `d` — delete highlighted comment (with `y/n` confirm)
  - `x` — toggle thread resolved (applied to root, whichever comment is
    highlighted)
  - `S` — submit highlighted local or edited-synced comment
  - `+` — enter reaction picker (see below)
- Open threads only:
  - `H` (view mode, panel focused; never while composing, editing or typing
    a `/` filter) toggles the panel between every thread and only the open
    ones: a thread that is resolved or outdated is hidden with all its
    replies. The palette's "Show Only Open Threads" does the same.
  - It narrows what scope and `/` already left, so `j`/`k`, `Ctrl-d`/`Ctrl-u`,
    `gg`/`G`, flash labels and the window all move among open threads only,
    and `J`/`K` and `Ctrl-n` go to the next or previous open thread in the PR.
  - While on, the header reads `open only · N hidden` after the label and any
    `/` filter text, in the filter's colour; N counts threads, not comments.
    The count on the right is what is shown. On a narrow panel the note is cut
    from its right end first, so the count stays whole.
  - When it hides every thread in scope, the panel says `No open threads · H
    shows all` instead of the no-comments text.
  - The highlight stays on the same comment when the toggle keeps it shown,
    and otherwise stays at its index, clamped — also when `x` resolves the
    highlighted thread and it leaves the panel.
  - It is kept per review in `.riff/<review>/panels.json`
    (`openThreadsOnly`), next to the review's marks, survives closing the
    panel and `gr`, and is read again when riff switches review.
  - Only the panel narrows: the diff's thread markers, `]r`/`[r`/`]R`/`[R`,
    the feed and the PR overview ignore it.
- Inline compose area:
  - Multiline input at the bottom of the overlay
  - `Ctrl-s` submits (saves the reply/edit locally — does *not* push to
    GitHub; that's `S`)
  - `Esc` discards when input is focused

#### Reactions

- `+` opens a **reaction picker row** at the bottom of the overlay:
  ```
  1:👍  2:👎  3:😄  4:🎉  5:😕  6:❤️  7:🚀  8:👀   (Esc)
  ```
- Pressing `1`–`8` toggles that reaction on the highlighted comment:
  - Not reacted → adds it.
  - Already reacted by current user → removes it.
- Picker closes after one pick (or Esc).
- Reaction summary shown under each comment body:
  `👍 3  ❤️ 1  👀 2` — own reactions shown bolded/underlined.
- Sync via `gh api repos/{o}/{r}/pulls/comments/{id}/reactions` (GET on
  fetch; POST/DELETE on toggle). Issue-comment reactions use
  `/repos/{o}/{r}/issues/comments/{id}/reactions`.

#### PR conversation overlay

- `gC` chord opens a **centered conversation overlay**. No line anchor.
- Stream combines chronologically:
  - PR-level issue comments (`gh pr view --json comments`)
  - Review bodies with non-empty text (`gh pr view --json reviews` →
    `body`, excluding `PENDING`)
- Same interaction model as the inline overlay: `j/k` to highlight, `r/R`
  reply, `e/E` edit, `d` delete, `+` react, `Ctrl-s` submit inline.
- `Shift-C` (existing "add PR-level conversation comment" action) is rebound
  to open this overlay in compose mode — single entry point.
- `]r` / `[r` chords do not traverse into PR-level comments (they're line-
  anchored thread motions only).

#### Motion between threads

- `]r` / `[r` — jump cursor in the diff to the next / previous commented
  line **and open the inline thread overlay there**. Works from any line,
  including lines without a comment — this is the keyboard entry point
  for "open the comment view on this file" without first having to land
  on a commented line. Pushes a jumplist entry (see spec 038).
- `]R` / `[R` — like `]r`/`[r` but skipping resolved threads.
- Within the overlay:
  - `j` / `k` — moves the highlighted comment within the *current* thread.
    Does **not** push a jumplist entry (no diff-cursor movement, no
    file/line change).
  - `Ctrl-n` / `Ctrl-p` — closes the current overlay and opens the
    next / previous thread (cursor follows in the diff). Pushes a
    jumplist entry — equivalent to `]r` / `[r` with the overlay already
    open.

#### Retirement of comments-view panel

- `Tab` is reclaimed for the jumplist `Ctrl-i` / view-toggle migration
  already in spec 038 — the comments-view panel is removed entirely.
- Existing comments-view actions/keybindings are removed from
  `src/features/comments-view/`. Module deleted.
- Batch review surface (`gS` → `ReviewPreview`) remains untouched — it is a
  separate modal and already stands alone.

### P2

- Resolved threads dim their gutter `●` indicator; `zr` inside the overlay
  toggles visibility of resolved threads in `]r` / `[r` motion (acts as a
  filter equivalent to `]R`/`[R` becoming the default).
- Reaction picker also accepts a direct chord — e.g. `+1` / `+-` / `+h` —
  so power users skip the picker row.
- Unread indicator: lightweight count badge in header (`💬 3 new`) when new
  PR-level comments arrive since last open.
- `gC` highlights unread entries on open.

### P3

- Inline-compose supports `@mention` auto-complete from PR participants.
- Reaction summary groups collapse to a single count when >4 types.
- Emoji picker for markdown body (`:shrug:` expansion).

## Technical Notes

### State

Extend / replace in `src/state.ts`:

```ts
export interface InlineCommentOverlayState {
  open: boolean
  mode: "view" | "compose" | "edit" | "react"
  /** Anchor in diff that drove opening */
  anchor: { filename: string; line: number; side: "LEFT"|"RIGHT" }
  /** Comments in the thread, in display order */
  threadCommentIds: string[]
  /** Currently highlighted comment id (for action target) */
  highlightedId: string | null
  /** Draft body for compose / edit */
  input: string
  /** When editing, the comment id being edited */
  editingId: string | null
}

export interface ConversationOverlayState {
  open: boolean
  mode: "view" | "compose" | "edit" | "react"
  entries: ConversationEntry[]   // chronologically merged
  highlightedId: string | null
  input: string
  editingId: string | null
}

type ConversationEntry =
  | { kind: "issue"; id: string; author: string; body: string; createdAt: string; reactions: ReactionSummary }
  | { kind: "review"; id: string; author: string; body: string; createdAt: string; state: "COMMENTED"|"APPROVED"|"CHANGES_REQUESTED"; reactions: ReactionSummary }
```

Remove from `AppState`:

- `commentsView`-related fields (whatever lives for the old panel)
- `threadPreview` (replaced by `inlineCommentOverlay`)

Add:

```ts
inlineCommentOverlay: InlineCommentOverlayState
conversationOverlay: ConversationOverlayState
```

Extend `Comment` in `src/types.ts`:

```ts
reactions?: ReactionSummary          // populated on fetch/sync
pendingReactions?: Map<Reaction, "add"|"remove">  // optimistic local state
```

```ts
type Reaction = "+1"|"-1"|"laugh"|"hooray"|"confused"|"heart"|"rocket"|"eyes"
type ReactionSummary = Record<Reaction, { count: number; viewerReacted: boolean }>
```

### Components

New components in `src/components/`:

- `InlineCommentOverlay.ts` — docked overlay; computes placement (below line
  if room, else above, else centered) from the current viewport and the
  anchor line's screen position. Uses OpenTUI absolute positioning.
- `ConversationOverlay.ts` — centered modal reusing the same internal
  composer + reaction-picker widgets.
- `ReactionPicker.ts` — horizontal row shown inside either overlay.
- `CommentComposer.tsx` — multiline input with `Ctrl-s` to submit, `Esc` to
  cancel; shared by both overlays and by edit flows.

Delete:

- `src/components/CommentsViewPanel.ts`
- `src/components/ThreadPreview.ts` (rolled into `InlineCommentOverlay`)

### Feature modules

New:

- `src/features/inline-comment-overlay/` — input dispatcher, open/close,
  mode transitions, action handlers.
- `src/features/conversation-overlay/` — same, for PR-level.
- `src/features/reactions/` — `toggleReaction`, `fetchReactions`, API
  wrappers around `gh api`.
- `src/features/thread-motion/` — `]r`/`[r`/`]R`/`[R` navigation helpers
  (builds a sorted list of anchors from `state.comments`).

Delete:

- `src/features/comments-view/`
- `src/features/thread-preview/`

### Providers

Extend `src/providers/github.ts`:

```ts
export async function fetchReactions(
  owner: string, repo: string, commentId: string, kind: "review"|"issue"
): Promise<ReactionSummary>

export async function toggleReaction(
  owner: string, repo: string, commentId: string, kind: "review"|"issue",
  reaction: Reaction, viewerReacted: boolean
): Promise<void>

export async function fetchConversation(
  owner: string, repo: string, number: number
): Promise<ConversationEntry[]>
```

Reactions are fetched lazily on overlay open (and memoized per session);
conversation is fetched when `gC` is first pressed and on explicit refresh.

### Key wiring

The plan below was written against the retired priority chain. The
panel's keys are now keymap layers
(`src/features/inline-comment-overlay/view-keys.ts` and
`composer-keys.ts`), and its chords live in `src/app/g-chord-commands.ts`
and `src/app/bracket-commands.ts`.

- Remove the `Tab`-to-toggle-view-mode branch (already slated by spec 038).
- `Enter` on a diff line with comments → open `InlineCommentOverlay` in
  view mode (replaces current thread-preview open path at ~line 691).
- `c` on any diff line → open overlay in compose mode.
- Modal section for `InlineCommentOverlay` captures all input when open
  (inserts above search-input / confirm-dialog blocks, below the big-modal
  blocks like action menu).
- `gC` chord opens conversation overlay.
- Rebind `Shift-C` from `add-pr-comment` action to "open conversation
  overlay in compose mode".
- `]r`/`[r`/`]R`/`[R` chords wired alongside existing `]f`/`[f` etc.

### Migration & testing

- Delete comments-view / thread-preview tests and rewrite equivalents for
  the overlay.
- Add unit tests for reaction toggle optimism (apply → rollback on API
  failure).
- Add unit tests for thread-motion ordering (by filename then line, stable
  across file additions).
- Manual test matrix:
  - Open overlay on: first line, last line, file-header line (should be
    no-op), line with 1 comment, line with long thread (wrap/scroll).
  - Overlay placement near top/bottom of viewport (dock above vs below).
  - Reply → submit → verify gutter indicator color change.
  - Edit own synced comment → `S` → verify GitHub PATCH.
  - Delete reply → thread remains with orphan gone.
  - React → re-react same → removal; network-fail → rollback.
  - `gC` with mix of issue comments and review bodies in correct
    chronological order.

### Risks / open questions

- **Docked positioning math**: OpenTUI's layout model needs to expose the
  screen y-coordinate of the anchored diff line at render time. If not
  available directly, we compute from scroll offset + vim cursor line.
  Prototype early to confirm feasibility.
- **Inline compose keybinding collisions**: `Ctrl-s` traditionally saves
  files in some shells — verify it's free inside the TUI's keypress stream.
  Fallback: `Ctrl-Enter`.
- **Reactions on pending (unsubmitted) comments**: disabled until the
  comment has a `githubId`. Show toast when user tries.
- **Review-body entries in conversation overlay**: are not editable (the
  review is already submitted). Skip `e`/`d` for `kind: "review"`; keep
  reactions and replies (replies become issue comments).
