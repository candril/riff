# Agent Threads

**Status**: In Progress

## Description

The way a PR written with an agent gets reviewed: open a draft PR from an
opencode session, read it in riff, write what is wrong as comments, then
switch to opencode and say "look at the comments". The comments are
prompts dressed as review comments. They go to GitHub, or sit as local
comments that riff keeps offering to publish, and the agent only hears
about them when it is told to look.

The chat column (spec 102) already talks about the code under the cursor,
but it is one conversation per review and its agent is read-only on
purpose. It cannot fix anything, and it does not know the code the way the
session that wrote the PR does.

Agent threads are line-anchored conversations that never go to GitHub.
They sit in a thread panel of their own, beside the one for human
threads. Three actors write in them:

- **You.**
- **riff's chat agent**, the default. It answers what it is asked, from
  the diff and riff's read tools, as in spec 102.
- **The PR's opencode session**, only when invited with `@opencode` or a
  slash command (`/fix`). It is the session that wrote the PR, and it
  holds the full code and its context: it fixes, changes, or explores
  deeper than riff's agent can.

When opencode is invited, the thread shows it working and then what it
did. It offers to push; you say so in the thread, or in opencode, and riff
loads the pushed diff.

The session works the other way too. riff's skill in opencode lets the
session open riff on the PR or a line, reply to or resolve an agent
thread, and start one on a line itself.

## Out of Scope

- **Publishing an agent thread.** No key, palette action or sync path
  sends one to GitHub. A record on the PR is the session's to post, when
  asked.
- **Reviewing the session's working copy.** riff shows the PR as GitHub
  has it. A fix is seen once it is pushed.
- **A session per thread.** One opencode session belongs to a PR; threads
  go to its subagents.
- **Agents other than opencode.** The transport is opencode's session API.
- **Linking a session by hand.** cardo knows which session belongs to a
  PR; without one, `@opencode` is not offered.
- **Local reviews.** Agent threads are for PRs; a local diff has the
  comment queue of spec 049.

## Capabilities

### P1

- **Agent threads on lines.** A thread is anchored like a comment, on a
  line or a range, and lives in its own thread panel. The human panel
  lists only human threads, the agent panel only agent threads; the diff
  marks each kind apart.
- **riff's agent answers by default.** A message without an invitation
  goes to riff's chat agent, with the thread so far and the anchor. Its
  answer is a reply in the thread.
- **Inviting opencode.** `@opencode` or a slash command in a message sends
  that thread to the PR's opencode session: the whole thread so far,
  riff's agent's answers included, and the anchor (file, line, hunk,
  selection). Offered only when cardo names a session for the PR.
- **One subagent per thread.** The lead session hands each invited thread
  to a subagent of its own and stays free for you to chat with in
  opencode.
- **Status from the session.** riff follows the thread's subagent and
  shows its state on the thread: queued, working (a spinner), done,
  failed. The state comes from the session's events, not from anything
  the agent remembers to post.
- **Results, not transcripts.** When the subagent is done, its final
  message lands in the thread with a one-line summary of what it touched
  ("edited 3 files"). Tool calls and narration stay in opencode.
- **One edit at a time.** Subagents read and explore in parallel; only
  one edits the workspace at a time, and a thread waiting to edit shows
  queued.
- **Push on request.** A finished fix ends with the offer to push, in the
  thread and in opencode. Answering "push" in either sends it to the lead
  session, which pushes everything ready; riff then loads the new diff at
  once rather than on its next poll.
- **riff's agent reads opencode's results.** A later message to riff's
  agent in the same thread carries what opencode did.
- **Scoped to the PR, found from anywhere.** A PR's agent threads, riff's
  chat session and the linked opencode session live in one place per PR,
  whatever directory riff is started from. Another PR never sees them.
- **The skill, the other way.** From opencode the session can open riff
  on the PR or on `file:line` in a new tmux window of its own tmux
  session, or jump an open riff there (`riff goto`, spec 115).

### P2

- From opencode, reply to an agent thread or resolve it
  (`riff threads reply|resolve`), and riff shows it as it happens.
- From opencode, start an agent thread on a line ("look here").
- Retry a failed thread, and stop a working one (the session's
  interrupt).

### P3

- A list of every agent thread across PRs with a working or queued
  subagent.

## Technical Notes

### Finding the session

cardo already ties opencode sessions to PRs. riff asks it, and never
reads cardo's or topic's state itself:

```
cardo session-for <pr-url> --json
→ { "sessionID": "ses_…", "directory": "/…/agents/x", "service": "http://…" }
```

That command does not exist yet; it is work in the cardo repo, and the
P1 capabilities that need opencode wait for it. No answer, or a session
that is gone, means riff's agent alone, and `@opencode` is not offered.

### Talking to opencode

An `OpencodeTransport` speaks the session API cardo already calls
(`/api/session/…`): send a message to the lead session, follow the event
stream, interrupt. riff's `Agent` interface
(`src/providers/agent/agent.ts`) is shaped for one linear conversation,
which the lead session is not, so this is its own transport beside it
rather than another `Agent`.

### Which subagent is which thread

riff's message to the lead carries the thread id, and the skill tells the
lead to put it in the subagent's title. riff matches child sessions of
the lead by that id, and follows each child's busy and idle events for
the thread's state. A child that never appears leaves the thread queued
until the lead goes idle, then failed.

### Storage

Per PR, outside any checkout: `~/.riff/gh-owner-repo-N/`. The `.riff/`
of the checkout riff runs in (`src/storage/resolve.ts`) is the wrong
place for this, because a riff started from another directory finds
another store:

```
~/.riff/gh-owner-repo-N/
├── agent-threads/<uuid>.md   # one file per thread, frontmatter + messages
├── chat.json                 # riff's agent session, as in spec 102
└── opencode.json             # the last session cardo named, for offline display
```

Threads are files like comments, so `riff threads` from opencode and the
riff on screen read and write the same ones. riff watches the folder:
nothing in riff watches `.riff/` today, and a reply written from opencode
has to appear without `gr`.

### After a push

The lead pushes; riff learns it from the thread's state and runs the
settler of `src/features/pr-operations/settle.ts` to refetch the PR,
since the head changed outside riff.

### Publishing

`src/utils/publishable.ts` excludes agent threads by kind, the same rule
that keeps a locally resolved thread off GitHub.
