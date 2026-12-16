# Agent Threads

**Status**: Done — the agent panel opens from the palette's Toggle Agent Threads; one edit at a time is the lead's to keep, by the skill
**Not built**: the list of agent threads across PRs (P3)

## Description

The way a PR written with an agent gets reviewed: open a draft PR from an
opencode session, read it in riff, write what is wrong as comments, then
switch to opencode and say "look at the comments". The comments are
prompts dressed as review comments. They go to GitHub, or sit as local
comments that riff keeps offering to publish, and the agent only hears
about them when it is told to look.

Agent threads are conversations that never go to GitHub. They sit in a
thread panel of their own, beside the one for human threads: one thread
for the whole PR at the top, which takes the place of spec 102's chat
column, and line-anchored threads below it. Three actors write in them:

- **You.**
- **riff's chat agent**, the default. It answers what it is asked, from
  the diff and riff's read tools, as in spec 102, and it is read-only.
- **The PR's opencode session**, only for a message that starts or ends
  with `/opencode` (or `/oc`) as a word of its own. It
  is the session that wrote the PR, and it holds the full code and its
  context: it fixes, changes, or explores deeper than riff's agent can.
  A PR with no session gets one: riff offers to start it in a jj
  workspace at the PR's head.

When opencode is invited, the thread shows it working and then what it
did. It offers to push; you say "/opencode push" in the thread, or ask
in opencode, and riff loads the pushed diff.

The session works the other way too. riff's skill in opencode lets the
session open riff on the PR or a line, reply to or resolve an agent
thread, and start one on a line itself.

## Out of Scope

- **Publishing an agent thread.** No key, palette action or sync path
  sends one to GitHub. A record on the PR is the session's to post, when
  asked.
- **Reviewing the session's working copy.** riff shows the PR as GitHub
  has it. A fix is seen once it is pushed.
- **An opencode session per thread.** One opencode session belongs to a
  PR; threads go to its subagents.
- **Other commands.** `/opencode` and its alias `/oc` are the composer's
  only commands.
- **Attaching in the composer.** The agent composer has no `@` picker:
  a thread is sent with its anchor, or the PR, already, and `@line`,
  `@selection`, `@file`, `@pr` and paths are plain text there. The local
  chat column keeps spec 102's.
- **Agents other than opencode.** The transport is opencode's session API.
- **Every opencode session in the picker.** It lists the sessions cardo
  weighs for a PR, or the checkout's for local changes; a session working
  elsewhere is not offered.
- **Forks.** A session is only started for a PR whose branch is on
  origin.
- **Local reviews riff cannot key.** Local changes off GitHub, outside a
  repo, or on no bookmark and no change riff can name keep the chat
  column and the comment queue of spec 049.

## Capabilities

### P1

- **Agent threads on lines.** A thread is anchored like a comment, on a
  line or a range, and lives in its own thread panel. The human panel
  lists only human threads, the agent panel only agent threads; the diff
  marks each kind apart. `A` in the diff, beside `c` and `C` that start a
  comment, starts one on the cursor's line or the selection, opening the
  agent panel in the human panel's place.
- **Threads follow their code.** A line thread stores its line, a hash
  of what the line read and hashes of the three lines above and below
  it (fewer at the file's edge), and across pushes riff looks for it in
  the file as it reads now, as spec 086 does for notes: the base for an
  anchor on a removed line, the PR's head otherwise. The lines between
  where those around it now stand are what replaced it, as a diff from
  the file it was anchored on would show: its own line there is `here`
  or `moved`; other lines there are `changed`, the thread following
  them, since changing the line is what `/opencode` on it usually does;
  nothing there means it was deleted, `lost`. Where the lines around it
  are gone too, and for a thread stored without them, the line alone is
  looked for nearby and is `lost` where it is not found. A moved thread
  shows `moved :3 → :5` and its sign sits on the new line; a changed
  one shows `changed :3 → :3-4` (`changed :3` where the new lines are
  where the old were) and its sign sits on the new lines' last; a lost
  one shows `⊘ lost`, has no sign in the diff and starts folded. Only
  where riff draws the thread changes: the stored anchor is never
  rewritten. An anchor without a hash stays where it was stored. `riff
  threads list --json` reports each thread's `drift` (`here`, `moved` or
  `changed` with its new `line` and `startLine`, or `lost`), read
  against the checkout, or the base for a removed-line anchor.
- **A thread for the whole PR.** The first thread in the agent panel has
  no anchor and stands where the chat column was. The chat column's key
  (Ctrl-r) opens and closes the agent panel as Ctrl-t does the human one:
  from anywhere it opens the panel focused, on the thread at the diff
  cursor if there is one (its shelf opened and the thread unfolded), and
  from inside the panel it closes it. In the panel `n` starts a thread on
  the PR and `r` replies to the highlighted one. A PR's chat history
  (`chat.json` in the
  PR's store) becomes this thread on the first load, its session resumed
  by riff's agent, and the file is renamed `chat.migrated.json` so it is
  taken once. Local changes keyed by their bookmark (see Storage) have
  agent threads as a PR has, the thread on the review in the chat's
  place, and their chat history becomes that thread the same way.
- **The human panel's keys.** The agent panel answers the human panel's
  keys the same way: `j`/`k` (and Ctrl-j/k, the arrows) walk the rows and
  bring the diff's cursor to the highlighted thread's line, `J`/`K`,
  Shift-↓/↑ and Ctrl-n the threads and shelves, `gg`/`G` the ends,
  Ctrl-d/Ctrl-u half a page of drawn rows, `za` folds or unfolds a thread
  and opens or closes a shelf, Enter goes to the thread's line with focus
  (on a shelf it opens or closes it; on the PR's thread it does nothing),
  `H` shows open threads only and is kept with the PR beside the human
  panel's own (`agentOpenThreadsOnly` in its panels file), `/` filters the
  threads by author, text or file in a prompt of the panel's own (spec
  065's routing; Enter keeps it, Esc drops it, Ctrl-f is the file picker
  here as on the human panel), Ctrl-e widens the thread column (one
  setting for both panels), `o` opens the thread's file in `$EDITOR` at
  its line, `Y` copies the highlighted message's text, `gx`/`gX` open or
  copy a link in the thread's messages, `g?` shows the keymap, `q` and Esc
  close the panel and Ctrl-h or Backspace go back to the diff. Neither
  panel follows the diff's cursor as it moves: the direction is panel to
  diff. Unlike the human panel, the agent panel opens on one thread:
  the one at the diff cursor (Ctrl-r), else the open thread with the
  latest message, unfolded and highlighted; every other thread starts
  folded. A thread started with `A` or `n` opens alone the same way. A
  folded thread that gets a message stays folded, its row's state saying
  the agent is working. `za` flips a thread's fold, kept
  across redraws and reloads until the panel opens again.
- **A lean panel.** The agent panel says less than the human one, which
  is unchanged. A folded thread's one row shows its anchor (`:3`, `:2-4`
  or `PR`) and the first line of its latest message; at its right edge
  only what needs the reader: the spinner while an agent has it
  (`⠹ opencode working`), `✗ failed`, where its line went (`moved :3 →
  :5`, `changed :3`, `⊘ lost`) and `✓ resolved` on the shelf. No count of its messages,
  no `✓ done`. A file's header names the file without counts; the
  panel's header keeps the total. In an open thread a message by the
  author of the one before has no author row, its text starting on the
  row the author's would be, unless that row carries an agent's state
  (`✓ done · edited 1 file`, a spinner); the thread's age is said once,
  on the author row of its last message's run. The key hints show only
  while the panel has focus, and only `n new  r reply  x resolve  za
  fold`; the rest are in `g?`.
- **`/opencode` in the composer.** A message whose first or last word is
  `/opencode` or `/oc` goes to the PR's opencode session; anywhere else
  in a message it is text. A `/` typed as the message's first character
  opens a picker offering `/opencode` and `/oc`, which Tab or Enter
  completes, as the comment composer's pickers do; without a chosen
  session `/opencode` is marked "choose session". The message is stored
  as typed, command included.
- **Choosing the session.** riff never links a session on its own. The
  first `/opencode` for a review key opens the session picker over the
  app: every session cardo weighs for the PR (`session-for --all`), best
  first, then the sessions in the reader's jj workspaces of the PR's repo
  whose `@` or `@-` has the head branch, when cardo does not know that
  checkout; each with why it is listed (created the PR, mentioned it, on
  its branch), where it works and how long ago it was active, then "New
  session" last. Each is read back from opencode's server, so a gone or
  archived session is not offered and the title and last activity are
  the server's. A cardo that predates `--all` gives its one pick, listed
  as "cardo's pick". `j`/`k`, the arrows and Ctrl-n/Ctrl-p move, Enter
  picks, Esc or `q` hands the message to riff's agent and chooses
  nothing; its prompt says no opencode session received the message, so
  it does not promise the change. The pick is linked, handed the thread and kept for the review
  key in `opencode.json` with when it was chosen; every later
  `/opencode` goes there without asking, and load and `gr` connect it
  again. A kept session that is gone by load or by a send is forgotten
  and the next `/opencode` asks again. A file from before the picker,
  which riff wrote whenever cardo answered, has no choice time and counts
  as none. The palette's Change opencode session opens the same picker
  with no message waiting.
- **Starting a session.** "New session" on a PR starts one in a checkout
  whose `@` bookmark has the PR when cardo lists one (`checkouts`) or riff
  finds one (`src/features/agent-threads/pr-checkouts.ts`), else
  riff finds the reader's clone of the PR's repo as storage
  does (`storage.repos`, the checkout riff runs in, `storage.basePath`),
  runs `jj git fetch` there, and adds a jj workspace at the head branch
  on origin as `<clone>/../agents/<repo>-pr-<N>`, from the default
  workspace's root, or reuses that directory when it is there. It starts
  a session in the workspace on the opencode service cardo watches
  (`service.json`), keeps it as the review key's choice, and hands it
  the thread as any invite, with the PR's url under the header of the
  first prompt so cardo links it too. The session opens with
  `opencode --session <id> <dir>` in a tmux window just left of riff's;
  outside tmux a toast says that command. Each step shows on opencode's
  pending row in the thread (`starting a session: fetching in …`), held
  in memory only; a step that fails fails the thread with its reason.
  With no clone found a toast says so, and riff's agent answers. A
  fork's PR fails the start.
- **opencode in local mode.** For keyed local changes the picker lists
  the sessions opencode has in the checkout's directory (the repo root,
  or the workspace a `name@` source names), asked of the live server
  with `GET /api/session?directory=…`, latest first. "New session"
  starts one in that checkout itself: no fetch and no workspace. It is
  linked, handed the thread and opened in a tmux window as a PR's is.
- **riff's agent answers by default.** A message without `/opencode` goes
  to riff's chat agent, with the thread so far and the anchor. Its answer
  is a reply in the thread, drawn as it streams in and replaced by the
  stored message once written. Each thread has a chat session of its own.
- **Resolving.** `x` resolves an agent thread onto its shelf, folded, as
  the human panel shelves resolved threads; Enter or `za` opens the shelf,
  and `x` on a resolved thread opens it again, unfolded. Either way the
  reader's own fold of the thread is dropped, so it takes its new default.
- **Inviting opencode.** `/opencode` starting a message sends that thread to
  the PR's opencode session as a terse prompt: one header line,
  `riff thread <id> · owner/repo#N · <anchor>` (`owner/repo@bookmark`
  for local changes; `path:line`,
  `path:start-end`, or `whole PR`), then `you: …` and `riff: …` lines,
  the leading `/opencode` or `/oc` taken out.
  The first invite carries the whole thread; a later one only what came
  after opencode's last reply in it, which the session already holds.
  The prompt gives no instructions: what to do with it is the skill's.
- **One subagent per thread.** The lead session hands each invited thread
  to a subagent of its own and stays free for you to chat with in
  opencode.
- **Status from the session.** riff follows the thread's subagent and
  shows its state on the thread: while an agent has it, the thread ends
  in a row for it, `opencode ⠹ queued` or `opencode ⠹ working`, or
  `riff ⠹ thinking` filling in with riff's answer as it streams. The
  stored answer takes the row's place and says `✓ done`; a failure stays
  on the row with its reason until the next message. A folded thread's
  one row carries the same state, but for `✓ done`. The state comes from the session's
  events, not from anything the agent remembers to post.
- **Results, not transcripts.** When the subagent is done, its final
  message lands in the thread with a one-line summary of what it touched
  ("edited 3 files"). Tool calls and narration stay in opencode.
- **One edit at a time.** Subagents read and explore in parallel; only
  one edits the workspace at a time; a thread waiting to edit gets the
  lead's word on what it waits for.
- **Push on request.** A finished fix ends with the offer to push, in the
  thread and in opencode. "/opencode push" in the thread, or asking in
  opencode, has the lead session push everything ready; riff then loads
  the new diff at once rather than on its next poll.
- **Reacting to a message.** `+` on a message opens the human panel's
  reaction picker, the same eight reactions, and drawn as the same pills
  under the message; picking one again takes it off. Reactions are the
  reviewer's alone and stay with the thread, never on GitHub. One added
  to opencode's message, while a session is linked, goes to that
  session as a reply does (delivery `queue`, for the thread's subagent,
  the thread queued until the lead takes it): the header line, then
  `you reacted 👍 (yes: do what you asked or suggested) to opencode: "<its
  first line>"`. 👍 means yes, do what that message asked or suggested;
  👎 means no, drop it (`(no: drop it)`); any other emoji goes as it is,
  for opencode to read. Taking a reaction off sends nothing, and one on
  riff's message or the reviewer's own is only shown.
- **riff's agent reads opencode's results.** A later message to riff's
  agent in the same thread carries what opencode did.
- **Scoped to the PR, found from anywhere.** A PR's agent threads, their
  chat sessions and the linked opencode session live in one place per
  PR, whatever directory riff is started from. Another PR never sees
  them.
- **The skill, the other way.** From opencode the session can open riff
  on the PR or on `file:line` in a new tmux window left of its own, in
  its tmux session, or jump an open riff there (`riff goto`, spec 115):
  `riff open <pr-url> [file[:line]]`. `riff open` alone decides from the
  caller's workspace (a jj workspace under `../agents/` reads as itself):
  when the bookmark on `@` or its nearest ancestor after `trunk()` equals
  its `@origin`, nothing but empty changes sits above it, and `gh` finds
  an open PR with it as head, it opens that PR; otherwise the same window
  on the workspace's local changes against trunk. In git without jj, the
  current branch against its upstream, clean and not ahead. The skill
  maps "open in riff" to plain `riff open` and "open pr" to that PR's
  link, found with `gh` when needed.

### P2

- From opencode, reply to an agent thread or resolve it
  (`riff threads reply|resolve`), and riff shows it as it happens.
- From opencode, start an agent thread on a line ("look here",
  `riff threads new`), and list a PR's threads (`riff threads list`), or
  read one whole with the reviewer's reactions (`riff threads show`).
- Retry a failed thread, and stop a working one (the session's
  interrupt). In the agent panel, on the highlighted thread, `R` sends
  the thread's last `/opencode` prompt to the linked session again, the
  prompt cut there, so what opencode answered to it is left out; not while
  opencode still has the thread, nor without a session linked. `S` stops
  a queued or working thread: its subagent interrupted, riff's prompt
  taken out of the lead's inbox, the thread failed as stopped and drawn
  `✗ stopped` with no reason under it; with no session linked it is only
  marked. Both are listed in `g?`, not on the panel's hints row.

### P3

- A list of every agent thread across PRs with a working or queued
  subagent.

## Technical Notes

### Finding the session

cardo ties opencode sessions to PRs. riff asks it, and never reads
cardo's or topic's state itself:

```
cardo session-for <pr-url> --json --all
→ { "candidates": [{ "sessionID": "ses_…", "directory": "/…/agents/x", "service": "http://…",
                     "title": "…", "updated": 1765…, "reasons": ["branch", "mentioned"] }],
    "checkouts": ["/…/agents/x"] }
```

Best first; a session found several ways is listed once with every
reason, and `checkouts` are the checkouts whose `@` bookmark has the PR.
A cardo without `--all` is asked `session-for <pr-url> --json` for its
one pick (`src/providers/opencode/cardo.ts`). The command lives in the
cardo repo. Ranking alone cannot pick right: a session that only
mentioned the PR outranks the one working on its branch, which is why
riff asks the reader (`src/features/agent-threads/session-candidates.ts`)
instead of linking cardo's first answer.

### Talking to opencode

An `OpencodeTransport` speaks the session API cardo already calls
(`/api/session/…`): send a message to the lead session, follow the event
stream, interrupt. Prompts go with delivery `queue`, so a message sent
while the lead is busy waits its turn instead of interrupting it. riff's
`Agent` interface (`src/providers/agent/agent.ts`) is shaped for one
linear conversation, which the lead session is not, so this is its own
transport beside it rather than another `Agent`.

### Which subagent is which thread

riff's message to the lead carries the thread id (and `metadata.riffThreadId`),
and the skill tells the lead to put it in the subagent's title. Leads
title subagents as they like ("Riff: remove state comment"), so the title
is one tie of several. `src/providers/opencode/transport-tracker.ts`
reads the server's events and ties a child session of the lead to a
thread when:

- its title names the thread (the whole id, or a prefix of eight or more
  characters); it stays tied for every later run;
- the lead's subagent call that starts or continues it names the thread
  in its description or prompt, or is made in the lead's answer to riff's
  prompt (from that prompt's `session.inbox.delivered` until the next
  input is delivered or the turn ends). The child is the one the call
  names (`input.sessionID`, a continued child, which has no
  `session.created`), else the next child created, else the call's
  `metadata.sessionID` on success. Tied this way it speaks for the thread
  for that run only. One child can hold several threads.

opencode keeps the thread terse: `riff threads react <id> 👀` when it
takes the thread up, `✅` (or `❌`) and one line at most when done, text
only to ask or answer a question. The reaction goes on the reviewer's last
message (`--message <n>` for another), is kept in the thread's
`opencode-reactions.md` and shows as a pill under it. 👀 makes the thread
working, ✅ done, ❌ failed; read back, a stored queued after any of them,
or a stored working after ✅ or ❌, gives way to what the reaction says.

The thread's state follows these rules, and the reactions above:

- **queued** while riff's prompt sits in the lead's inbox, and only then.
- **working** from the moment a turn of the lead takes the prompt
  (`session.inbox.delivered`), and while a child tied to the thread runs.
- **done** when opencode replies in the thread: `riff threads reply` run
  by the lead or a child (which itself sets `done`, and the child's final
  text is then not posted again), the tied child's final text posted as
  the result, or, when the lead's turn ends having started no subagent,
  its last text in answer to riff's prompt posted as the result. Only the
  answer to riff's own prompt is posted, never the rest of a turn the
  prompt was queued into.
- **failed** when the run fails or is interrupted, when the lead's turn
  ends having taken the prompt with no subagent and no text (`no answer`),
  when the session is archived or deleted, or when the reader stops it
  (`stopped`; `stopped before opencode started it` while still in the
  inbox, which the stop also takes back out). A turn that started a
  subagent that has not shown up yet leaves the thread working for it.

No state is "queued for good": every state but done and failed has an
event that ends it.

**A stored claim never outlives a reply.** `queued` and `working` are
written with the time they were written (`stateAt` in thread.md). A
thread whose opencode reply after the reviewer's last `/opencode`
message is newer than that time loads as done, with no session asked
and the file left as it is (`outlivedByReply` in
`src/features/agent-threads/evidence.ts`, applied by the store's
loader); a thread stored without `stateAt` counts as older than any
reply. One written after the reply stands: the lead answered, then a
subagent took the thread up again.

**On load** (a restart, or a reconnect after the stream dropped), events
are not replayed. A thread still `queued` or `working` is followed once
the link is up and the threads are read, in whichever order those
finish, and read back from the session: the lead's children
(`/api/session?parentID=`), what runs now (`/api/session/active`), the
lead's messages in pages of 200 (opencode refuses a larger `limit`)
back to riff's oldest prompt among them, five pages at most, and its
inbox. The
user message with the thread's `riffThreadId` and the turn after it say
what happened: a `riff threads reply` for it is done; a subagent it
started or continued (or a child titled for it created after the prompt)
that still runs is working, one that finished has its final text fetched
and posted; a turn that ended with text posts it, one that ended silent
fails with no answer, one still running is settled by its end as a live
one would be. A prompt still in the inbox is queued; one the messages
reach back past without finding is failed (`opencode has no record of
riff's prompt`); when they do not reach back that far the state is left
as stored.

A child opencode never ends (still listed active after its last message)
keeps its thread working until it does; stopping the thread ends it.

### Storage

Per line of work, outside any checkout: `~/.riff/<owner>-<repo>/<bookmark>/`
(`src/storage/review-key.ts`). A PR is keyed by its head branch, local
changes by the bookmark on `@` or its nearest ancestor in `trunk()..@`
(a bookmark on origin counts, so a workspace made at a PR's head keys
right), or the git branch. So `riff <pr-url>` and `riff` in a workspace
on that bookmark read and write the same agent threads, comments and
chat, whichever opened first. Without a bookmark the work is keyed
`change-<id>` by the change id of `roots(trunk()..@)` and moved under
the bookmark once one appears, also while riff runs (`gr`). The `.riff/`
of the checkout riff runs in (`src/storage/resolve.ts`) is the wrong
place for this, because a PR opened from the main clone and its local
changes in a workspace find different ones.

What riff stored before reviews were keyed moves into the key once
(`src/storage/review-key-resolve.ts`): a PR's `~/.riff/gh-owner-repo-N/`
and `<.riff>/comments/gh-owner-repo-N/` when the PR is opened, and when
local mode opens first, the PR found in `~/.riff/<owner>-<repo>/prs.json`
or asked of `gh pr list --head <bookmark>` once per bookmark. A fork's
PR is not keyed and keeps `~/.riff/gh-owner-repo-N/`. The workspace's
pooled `local` store (spec 049) moves into the key as well. Viewed
state, the visit and the info panel's sections stay per PR (or per
workspace) in the checkout's `.riff/`: they are about GitHub's view of
the PR, not the line of work. A bookmark holding `/` is URI-encoded into
one directory. `riff threads`
takes `--pr owner/repo@bookmark` for local changes, and without `--pr`
the checkout's bookmark first, then its PR.

```
~/.riff/<owner>-<repo>/
├── prs.json                           # which bookmark each PR is on, which bookmarks gh was asked about
└── <bookmark>/
    ├── comments/                      # spec 004's comment files
    ├── chat.json                      # spec 102's chat, until it becomes the review's thread
    ├── marks.json, panels.json
    ├── agent-threads/
    │   └── <thread-id>/
    │       ├── thread.md              # anchor, state, sessions; frontmatter
    │       ├── reactions.md           # the reviewer's reactions by message file
    │       └── <time>-<author>-<id>.md  # one file per message
    └── opencode.json                  # the session chosen for /opencode, with when
```

One file per message means riff and `riff threads` from opencode never
write the same file. A message is written once, so its reactions sit
beside it in `reactions.md` (`<message file>: +1 heart`), rewritten under
the thread's lock as `thread.md` is. riff watches the folder with `fs.watch`, and polls
it every 5 seconds while an agent thread is open or working, since a
watch can miss events; a reply written from opencode appears without
`gr`.

### The skill

`riff threads install-skill` writes the skill to
`~/.config/opencode/skills/riff-threads/SKILL.md`; the plugin copy is
`plugins/riff/skills/riff-threads/`. It teaches the lead how to hand a
thread to a subagent, how to read riff's prompt (its header line, the
`you:` and `riff:` lines, and that a later prompt
carries only what is new), to act on the last `you:` line, what a
reaction on one of its messages means (👍 yes, 👎 no, any other as it
is), to keep what
lands in riff's narrow panel to two or three sentences with the outcome
first, to answer with
`riff threads reply`, and to open riff with `riff open`.

### After a push

opencode has no push event. riff reads the lead session's tool calls and
takes a successful `git push` or `jj git push` as the push, then runs the
settler of `src/features/pr-operations/settle.ts` to refetch the PR,
since the head changed outside riff.

### Publishing

`src/utils/publishable.ts` excludes agent threads by kind, the same rule
that keeps a locally resolved thread off GitHub.
