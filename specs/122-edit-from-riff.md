# Edit from riff

**Status**: Done — declining the push restores the edit workspace's operation from before the batch (`jj op restore`), so the local bookmark goes back to where origin has it and the next apply is not refused; the header reads `✎ N · K stale · F ✗`; the sync preview has no cursor, so `o` in its Edits section hands every edit marked ✗ to opencode in turn; the one lock for `ge` and apply (`src/features/edits/workspace-lock.ts`) holds within one riff process; ownership is read in `app.ts` (an unknown viewer counts as someone else's PR), with no `ownership.ts`

**Not built**: a toast when `ge` on a PR with no clone, or a fork's, keeps nothing; placing or following a pending insertion made against an older head (it replaces no line, so neither apply nor drift has anything to find), or a hand deletion; the `moved` note for a pure deletion, which has no ghost row to carry it; P4: an edit whose verify thread is deleted stays with opencode until `X` drops it, and a hand edit verified once is not handed over again unless it is re-made

## Description

Some review comments are edits written out in words: "rename this",
"drop the else", "this should be `>=`". It is quicker to make the edit
than to describe it, and riff already opens a file in `$EDITOR` at the
cursor (`ge`). Today what you change there either goes nowhere (in PR
mode `ge` opens a temp copy and throws it away) or lands in the working
copy with nothing telling it apart from the change under review (in
local mode).

riff should keep the edits you make from it, and know where they go:

- **A PR.** The edit is kept as a pending edit for the PR's line of
  work, drawn in the diff where it would go, and applied with the others
  when you say so, then pushed. Whose PR it is decides only how the
  batch lands:
  - **Your own PR**: one patch, absorbed by jj into the commits that own
    the lines; what absorb cannot place becomes a commit on top.
  - **Someone else's PR**: one new commit on top of theirs, pushed
    without rewriting anything they wrote.
  The PR's opencode session is asked only when an edit does not apply
  (P3).
- **Local changes.** nvim edits the working copy itself, as `ge` does
  now. riff marks the lines you changed from it apart from the change
  you are reviewing, and can have jj absorb them into the change they
  belong to.

An edit is only ever what *you* changed in that editor session. riff
snapshots the file when nvim opens and diffs against that snapshot when
it closes, so local edits made before, edits to other files, and the
agent's work in the same workspace are never part of it.

## Out of Scope

- **Editing in riff.** riff has no editor. The edit happens in
  `$EDITOR`; riff captures it.
- **GitHub suggestions.** An edit never becomes a review comment with a
  ```` ```suggestion ```` block. It is applied as a commit or not at all.
- **Edits nvim makes to other files.** Only the file riff opened is
  snapshotted and diffed. A `:e other.ts` in the same session, a
  rename refactor across files, or a formatter touching siblings is
  not captured (and in local mode simply stays in the working copy,
  unmarked).
- **File mode** (`riff <path>`, spec 083). There is no change under
  review to apply to or tell apart from.
- **Forks.** Applying needs the head branch on origin, as starting a
  session does in spec 121. On a fork's PR `ge` behaves as it does
  today and keeps nothing, whoever wrote the PR.
- **Resolving conflicts in riff.** An edit that does not apply is
  re-edited or handed to opencode; riff shows no merge UI.
- **Pushing without asking.** Apply ends in a push. riff confirms first,
  every time, and there is no setting to skip it.

## Capabilities

### P1

Capture, own-PR and others'-PR pending edits with apply, and local-mode
marking.

- **Capturing an edit.** `ge` (and `gE` in a tmux window) opens the file
  at the cursor's line as today. Before nvim starts riff reads the file it
  is about to open (the *baseline*); when nvim exits (for `gE`, when the
  tmux window closes) riff diffs baseline against the file and keeps each
  hunk as one *edit*. Nothing changed, nothing kept. A toast says what
  was kept: `2 edits kept in src/foo.ts`. `gE` hangs off the tmux
  opener's window-close callback (it deletes temp files there today); if
  that proves unreliable, P1 ships `ge` only and `gE` capture moves to
  P2.
- **Whose PR it is.** A PR whose head branch is on origin takes edits.
  It is your own PR when its author is the viewer, someone else's
  otherwise; that only decides how apply lands (below). A fork's PR
  takes none.

**A PR**

- **Where nvim opens.** In riff's edit workspace for the repo
  (`<clone>/../agents/<repo>-riff-edits`, a jj workspace added once from
  the default workspace as spec 121 adds a session's), never in a
  checkout someone works in: a checkout of the PR is usually where its
  opencode session works, and an edit written into it would mix with the
  agent's uncommitted work and be applied twice (once by being on disk,
  once by the patch). Before each `ge` riff resets the workspace to the
  PR's head: `jj git fetch` when `<bookmark>@origin` is not the loaded
  head, then `jj new <bookmark>@origin`, and writes the file's pending
  edits into it. nvim then opens the file at its real path in a real
  project, so language server, formatter config and project root work.
  The baseline is the file as it reads at the head, *without* the
  pending edits, so reverting a pending edit in nvim drops it, and
  editing it again replaces it. After capture riff abandons the change
  (`jj abandon @`): the edits live in the store, not in the workspace.
  If the fetch fails or the head cannot be reached, `ge` says so and
  opens nothing.
- **Pending edits.** Each kept hunk is stored under the review key (see
  Storage) with the commit it was made against (the loaded head), the
  lines it replaces and the lines it writes. It survives restarts and is
  shared between `riff <pr-url>` and `riff` in a workspace on the
  bookmark, as agent threads are.
- **In the diff.** A line a pending edit replaces carries the edit sign
  `✎` in peach, the colour no comment sign uses. Below the last replaced
  line, the edit's new lines are drawn as ghost rows: dimmed text on a
  peach-tinted `base`, no line numbers, the sign in the gutter. In split
  view the ghost rows sit in the new half with filler in the old half. A
  pure insertion is drawn as ghost rows below the line it follows; a pure
  deletion only marks the lines. The diff's cursor walks ghost rows like
  any row; `c`, `A` and `gb` on one act on the line above it. Where an
  edit's line also has a comment, the comment's sign wins (as review
  comments win over agent threads in `commentSigns`); the ghost rows
  still show.
- **Header counter.** The header shows `✎ 3` while the review has pending
  edits, `✎ 3 · 1 ✗` when some do not apply.
- **Jumping.** `]e` / `[e` go to the next / previous pending edit across
  files, wrapping, as `]r` / `[r` do for threads.
- **Dropping one.** `X` on a line or ghost row of a pending edit drops it,
  after a confirm. Reverting the lines in `ge` drops it too.
- **Stale edits.** An edit made against a commit that is not the loaded
  head is not drawn in P1; it counts in the header as stale and still
  applies (below) if its replaced lines are found. Drawing it where its
  lines moved to is P2 (drift).
- **Applying.** The sync preview (`gs`) lists pending edits in a section
  of their own, file by file with each hunk's diff, beside the comments
  it already lists; the palette's Apply edits opens it on that section.
  Confirming applies every pending edit as one batch:
  1. In the edit workspace, run `jj git fetch` and
     `jj new <bookmark>@origin` — but only if a local bookmark, where one
     exists, equals its `@origin`; otherwise apply stops and says so
     (someone has unpushed work on it).
  2. Write each edit into the file: its replaced lines must be found
     exactly once in the file as it reads at the head (at their stored
     line when the head is the edit's base, anywhere in the file
     otherwise). An edit whose lines are not found once does not apply:
     it stays pending, marked `✗ does not apply`, and the batch goes on
     without it.
  3. `jj describe -m "riff: edits from review"`. Then, by whose PR it is:
     - **Own PR**: `jj absorb --from @ --into 'trunk()..<bookmark>'`.
       Hunks absorb cannot place (lines no commit of the stack touched)
       stay in `@`. If `@` is not empty it becomes a commit of its own
       on top of the stack; if it is empty it is abandoned.
     - **Someone else's PR**: no absorb. `@` is the one new commit on
       top of theirs; their commits are never rewritten.
     The bookmark moves to the top of the result.
  4. Confirm the push, on every apply. The dialog lists what the push
     sends: for your own PR the commits absorb rewrote and the remainder
     commit if there is one, and that it rewrites the remote branch; for
     someone else's PR the one new commit, pushed as a fast-forward. On
     yes, `jj git push -b <bookmark>`; jj refuses if origin moved since
     the fetch, and riff says so and keeps the edits pending. A push
     GitHub refuses (no write access) is reported the same way.
  5. Applied edits are deleted from the store, the settler
     (`src/features/pr-operations/settle.ts`) refetches the PR, and the
     edit workspace's `@` is left as a new empty change.
  Every step shows in the sync preview's status line, as spec 121's
  session start does on its pending row; a failed step stops the batch,
  leaves the edit workspace as it is for inspection (`jj op log` there
  undoes it), and keeps every edit pending. The next `ge` resets the
  workspace with `jj new` and leaves the failed change where it is.

**Local mode**

- **Hand edits in their own change.** When `@` is itself one of the
  reviewed changes, `ge` first asks (a confirm) whether to start a new
  change for the edits: yes runs `jj new` and refreshes, so the hand
  edits sit in a change of their own above the reviewed stack; no opens
  nvim on `@` as it is, and the edits are only marked. When `@` is
  already above the reviewed stack (empty, or holding earlier hand
  edits), `ge` does not ask.
- **nvim edits the working copy.** `ge` opens the real file, as now. The
  baseline is read the same way, and each kept hunk is recorded as a
  *hand edit* for the review key, with the change id of `@` it was made
  in.
- **Marked apart.** A line a hand edit wrote carries the edit sign `✎` in
  the diff instead of looking like the rest of the reviewed change. A
  hand edit whose lines no longer read as recorded (changed again, or
  gone) is forgotten on the next load; there is nothing to apply, only a
  mark to drop. `]e` / `[e` jump between hand edits, the header counts
  them, `X` forgets one (the lines stay; only the mark goes).

### P2

- **Drift.** Pending edits and hand edits follow their lines across
  pushes and reloads the way agent threads do (spec 121,
  `src/utils/line-drift.ts`): each stores the hash of its replaced lines,
  and is `here`, `moved` or `lost` against the loaded head. A moved edit
  is drawn at its new place with `moved :3 → :5` on its first ghost row;
  a lost one is not drawn, counts as `✗` in the header and is listed in
  the sync preview as not applying. The stored anchor is never
  rewritten, as with threads.
- **`gE` capture**, only if the tmux window-close callback proves
  unreliable for P1.

### P3

- **opencode for what does not apply.** In the sync preview, an edit
  marked `✗` can be handed to the PR's opencode session: riff starts an
  agent thread anchored at the edit's stored lines whose first message
  is `/opencode` followed by the edit as a ```` ```diff ```` block and
  "apply this to the current head", and the edit leaves the pending list
  once the thread exists (the thread is the record from then on). The
  session is chosen as spec 121 chooses it. This is P3 because P1's
  exact-match placement (plus absorb on your own PR) covers the common
  case mechanically, and an edit that fails can always be re-made with
  `ge` on the new head.
- **Absorb in local mode.** `ga` (and the palette's Absorb hand edits)
  runs `jj absorb` in the checkout, offered only when the hand edits sit
  in a change of their own above the reviewed stack (what `ge`'s
  `jj new` gives). It shows what absorb moved and where, refreshes, and
  drops the marks of hand edits that left `@`. `jj undo` reverts it;
  riff says so in the toast. P3 because the marks alone already answer
  "which of these lines did I just type", and absorb in a checkout where
  you also work by hand is something you may rather run yourself.
- **`riff edits list --json`**, so the opencode skill can read pending
  edits the way it reads threads.

### P4 — Verified by opencode

Apply (P1) writes the edits into the head and pushes without building
anything. An edit that compiles in your head but not in the project
reaches the branch all the same. The PR's opencode session has a
checkout, a build and the tests: it can apply the edits, check them,
and push only what is green.

- **Handing them over.** In the sync preview's Edits section, `v` hands
  every pending edit riff alone has to the review's opencode session,
  beside Enter (apply directly) and `o` (the ✗ ones). The section's hint
  reads `v verify`. It is one agent thread: on the edit's lines when there
  is one edit, on the PR as a whole when there are several. Its message is
  `/opencode`, a short instruction and every edit as a ```` ```diff ````
  block: apply them to the current head in your checkout, build, run the
  tests they affect, push only when green; react 👀 / ✅ / ❌ and reply one
  line, the commit id and "tests green", or what failed. It is sent as
  `/oc` in the agent composer is (`sendAgentMessage`), so the session is
  the one chosen for the review, or the session picker asks; the prompt
  carries the terse rules every `/opencode` prompt carries. The preview
  closes first, since the picker may need the screen.
- **With opencode.** The edits stay in the store, each marked with the
  thread (`opencode: <thread id>` in its frontmatter). A marked edit's
  sign is `✎` in teal instead of peach, on its lines and ghost rows; the
  header counts it apart, `✎ 3 · 2 with opencode`; the sync preview lists
  it under its range as `✎ with opencode`. It is never stale or ✗ — the
  push it waits for moves the head under it — and neither Apply, `o` nor
  `v` takes it again.
- **Landed.** When the thread ends ✅ and the loaded head carries the
  edit (a head other than the one it was made on, with the edit's written
  lines found near where it wrote them, or a deletion's lines gone), riff
  deletes it from the store and toasts `N edits landed`. ✅ on a head that
  does not carry it yet keeps it waiting; the refresh opencode's push
  brings settles it.
- **Back.** ❌ on the thread, a thread that failed or was stopped (`S`), or
  riff's agent answering in opencode's place (the picker dismissed) hands
  the edits back: the mark is removed, they are plain pending edits again,
  and a toast says so.
- **Settling** runs after each frame (`createVerifySettler`), from the
  threads, the head and the files riff already loads; it costs no request.
  An edit whose thread is not loaded is left as it is.
- **Local mode.** The palette's Verify hand edits, and `gv`, hand the hand
  edits opencode has not been handed to the session in the same way. The
  instruction differs: the edits are already in the working copy; build
  and run the affected tests there, and commit or push nothing. ✅ marks
  them verified (`verified: true`): the sign turns green and the header
  counts them after a `✓`. ❌ or a stop hands them back as plain hand
  edits.
- **`riff edits list`** shows the state: `opencode: { thread, state }` in
  `--json` (`with-opencode` or `verified`, null for an edit riff alone
  has), `[pending, with opencode 3f9c2a1e]` in the list.
- **The riff-threads skill** tells opencode what a "Verify these edits"
  thread wants, and that its push, for those edits only, is the one
  opencode makes without being asked again.

## Keys

Checked against `src/app/bracket-commands.ts`, `src/app/g-chord-commands.ts`
and `src/features/diff-view/input.ts`:

| Key | Where | What | Free? |
|---|---|---|---|
| `ge` / `gE` | diff, tree | open in `$EDITOR` / tmux window, now capturing the edit | existing, behaviour extended |
| `]e` / `[e` | diff | next / previous edit | free (bracket layer has f u o r n g m c) |
| `X` | diff | drop the edit at the cursor (confirm) | free in the diff layer (`x` is viewed) |
| `ga` | anywhere `g` chords work | absorb hand edits (P3, local mode) | free (`g` layer has no `a`) |
| `gs` | anywhere | sync preview, now with an Edits section | existing |
| `v` | sync preview, Edits section | hand the pending edits to opencode to verify (P4) | free (the preview has Enter, Tab, `o`, Esc) |
| `gv` | anywhere `g` chords work | verify hand edits (P4, local mode) | free (`g` layer has no `v`) |

`gf` is the follow-link chord in the code, not open-in-editor as the
AGENTS.md action table says; the spec builds on `ge`.

## Technical Notes

### Capture

One function for every mode: `captureEdit(path, open)` reads the
baseline, runs the opener (`openInPlace` on the working copy or on the
file in the edit workspace, or the tmux opener with its close callback),
reads the file again and diffs the two. There is no line-diff dependency
in the repo; a Myers diff over lines in `src/utils/line-diff.ts` is
small, or `git diff --no-index -U0` on the two files does it without
code. Hunks are kept with zero context; each stores `startLine` and
`endLine` of the replaced lines in the baseline (equal-minus-one for an
insertion), `before` and `after` lines, and a hash of `before` for
drift.

On a PR the baseline is the file at the head and the opened file is the
head plus pending edits, so the hunks of one capture replace all pending
edits of that file.

### The edit workspace

The edit workspace is riff's own, so neither `ge` nor apply ever moves
the `@` of a workspace an opencode session or the reader is working in.
It serves one `ge` or one apply at a time; a second waits for the first,
with a toast.

On your own PR, absorb rewrites commits those other workspaces descend
from; jj rebases their `@` and they report `working copy is stale` until
`jj workspace update-stale`. The confirm dialog says so when cardo lists
a checkout on the bookmark. On someone else's PR nothing is rewritten:
a checkout on the bookmark sees the new commit after its next fetch.

The workspace is found or added with the code spec 121 uses to start a
session (`src/features/agent-threads/start-session.ts`: the clone from
`storage.repos`, the default workspace's root), under another directory
name.

### Storage

Under the review key, beside agent threads:

```
~/.riff/<owner>-<repo>/<bookmark>/
└── edits/
    └── <id>.md            # one per hunk; frontmatter + the hunk as a ```diff block
```

````markdown
---
id: 7f3c…
kind: pending          # pending (PR) | hand (local mode)
path: src/foo.ts
base: 52b0fd1e…        # head sha (pending) or @'s change id (hand)
startLine: 41
endLine: 43
beforeHash: 9a1e…
capture: 2c81…         # one nvim session; edits of one capture are listed together
created: 2026-12-15T10:24:43Z
state: pending         # pending | failed, with reason
opencode: 3f9c…        # P4: the agent thread verifying it; absent while riff alone has it
verified: true         # P4: a hand edit opencode tested green
---
```diff
-  if (a > b) {
+  if (a >= b) {
```
````

One file per hunk, as one file per comment and per message: drift,
drop and failure are per hunk, and `riff edits list` can read them
without a lock.

### File structure

```
src/features/edits/
├── state.ts        # createEditsState(): pending and hand edits, failed marks (ADR-003)
├── capture.ts      # baseline, open, diff → hunks
├── open.ts         # where nvim opens: the edit workspace reset to head (PR) or the file (local)
├── workspace.ts    # the edit workspace: find or add, reset to head, one user at a time
├── ownership.ts    # own PR, someone else's, or a fork (no edits)
├── apply.ts        # placement, absorb (own PR) or a commit on top (others'), push
├── drift.ts        # P2: here / moved / lost, on utils/line-drift
├── absorb.ts       # P3: local-mode jj absorb
├── verify.ts       # P4: the verify thread, its outcome, landing and the settler
└── keys.ts         # X; ]e/[e live in bracket-commands
src/storage/edits.ts, edits-md.ts
src/diff-rows/signs.ts          # editSigns beside commentSigns
src/diff-rows/ghost-rows.ts     # an edit's new lines as rows both diff views draw
src/components/header-model.ts  # the ✎ counter
src/features/sync-preview/      # the Edits section and its apply status
src/utils/line-diff.ts          # if not git diff --no-index
```
