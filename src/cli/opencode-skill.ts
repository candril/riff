/**
 * The opencode skill for the lead session riff sends agent threads to
 * (spec 121). riff has no slash command in opencode: a riff thread message
 * that starts or ends with `/opencode` (or `/oc`) is the only trigger, and this skill
 * is how the lead knows what such a message wants. It is the riff-threads skill, not riff-comments: those are
 * local review notes for a Claude session, these are live threads.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const OPENCODE_SKILL_RELATIVE_PATH = join(".config", "opencode", "skills", "riff-threads", "SKILL.md")

export const RIFF_THREADS_SKILL = `---
name: riff-threads
description: Handle messages riff sends from its agent threads — prompts that carry a riff thread id, written by a reviewer with /opencode on a line of a pull request. Use whenever a message names a riff thread, asks for a fix on a PR line from riff, or asks to push from a riff thread.
---

# riff agent threads

riff is a code review tool. A reviewer starts or ends a message with
\`/opencode\` (or \`/oc\`) in a thread on a line of a pull request, and riff sends that
thread to this session as a prompt, the command taken out. \`/opencode\` is
riff's command, not one of this session's: a message from riff is the only
way in.

## What riff sends

A prompt that starts with \`riff thread <id>\` comes from riff:

\`\`\`
riff thread 3f9c2a1e-7b04-4c1d-9e2a-5d8f6b3c0a17 · owner/repo#7 · src/greet.ts:10-12

you: why a template literal?
riff: It reads better than concatenation.
you: switch the farewell too
\`\`\`

- The header line is the thread id, the review (\`owner/repo#N\` for a
  PR, \`owner/repo@bookmark\` for local changes), and where the thread sits:
  \`path:line\`, \`path:start-end\`, or \`whole PR\`. \`(old)\` after it means
  the base's line numbers, a removed line. Read the file at the PR's head
  for the code around it.
- A session riff started for the PR gets the PR's url on the line under
  the header of its first prompt. It runs in a jj workspace at the PR's
  head, made for it beside the reader's clone. One riff started for local
  changes runs in that checkout itself.
- Then who said what: \`you:\` is the reviewer, \`riff:\` is riff's own
  agent, which reads the diff and answers questions. The first prompt for
  a thread carries all of it; a later one only what was said since your
  last reply in that thread, which you already have.
- Act on the last \`you:\` line, with the rest as its context.

A reaction comes the same way, the reviewer's answer to one of your
messages in the thread, which the line quotes:

\`\`\`
riff thread 3f9c2a1e-7b04-4c1d-9e2a-5d8f6b3c0a17 · owner/repo#7 · src/greet.ts:10-12

you reacted 👍 (yes: do what you asked or suggested) to opencode: "Want me to switch the farewell too?"
\`\`\`

- 👍 is yes: do what that message asked or suggested.
- 👎 is no: drop it, change nothing, and react ✅.
- Any other emoji comes as it is; read it as a reaction to that message
  and act on it, or ask when it is unclear.
- Hand it to the thread's subagent, as any other message for the thread.

## One subagent per thread

Hand each riff thread message to its own subagent. Do the work there, not in
this session.

- The subagent's title must contain the thread id from the header, whole
  or its first eight characters, as a token of its own, e.g.
  \`riff thread 3f9c2a1e: fix null check\`. riff finds the subagent by that id
  in its title and shows its progress in the thread; a title without it, with
  fewer than eight of its characters, or with the id glued to other letters
  or digits, leaves the thread stuck at queued.
- A later message for the same thread id goes to a new subagent titled the
  same way. Hand it what riff sent, and what the earlier subagent for that
  thread found and did, since riff now sends only what is new.
- Never put two threads in one subagent.

When you cannot start the thread's subagent now (another subagent is
editing the same files, say), just start it later; do not reply to the
thread to say so. Any reply ends the round: riff marks the thread done and
the reviewer reads it as your answer. riff shows the thread as queued
until the subagent titled with its id starts, whenever that is.

## One edit at a time

Subagents may read, search and explore in parallel. Only one of them edits
the workspace at a time; the others wait until it is done before they
change a file. Tell each subagent which one it is.

## Terse in the thread

- Taking a thread up: \`riff threads react <id> 👀\`.
- Done: \`riff threads react <id> ✅\` (❌ when it failed), and a final message of one line at most, e.g. "done in wpupvypy".
- Write more only to ask a question you must ask, or to answer one the reviewer asked, with \`riff threads reply\`.
- Never a summary, file list or recap: the details stay here in opencode.

Tell each subagent these rules: its final message is what riff shows in
the thread. A subagent that made a fix may end its one line with "push?",
e.g. "done in wpupvypy, push?". It never pushes on its own.

## Pushing

Never push unasked. When asked to push, in this session or with
"/opencode push" from a riff thread, push everything that is ready: every
finished fix, not only the one in that thread. riff reloads the PR when it
sees the push.

## Reading and answering threads

\`\`\`sh
riff threads list [--json]              # id, anchor, state, last message
riff threads show <id> [--json]         # the thread whole, with reactions
riff threads react <id> <👀|✅|❌>      # on the reviewer's last message
riff threads reply <id> "<text>"        # a question, or the answer to one
riff threads resolve <id>               # mark it resolved
riff threads new <file:line> "<text>"   # start a thread on a line
riff edits list [--json]                # the reviewer's pending edits: lines, before/after, state
\`\`\`

Everything written here shows in riff as from opencode. Each takes
\`--pr <url|owner/repo#N|owner/repo@bookmark>\`, the last as the header names
local changes; without it, the checkout's bookmark, else its branch's PR. An
\`<id>\` may be shortened to any prefix only one thread starts with. Use
\`new\` to raise something on a line the reviewer should see; a subagent's
final message already lands in its thread, so it needs no \`reply\`.

A thread whose first message is a \`\`\`diff block and "apply this to the
current head" is an edit the reviewer made in riff that no longer applies:
make the same change where those lines are now. \`riff edits list\` shows
the edits still pending.

## Verifying the reviewer's edits

A thread whose message starts "Verify these edits" carries the edits the
reviewer made in riff as \`\`\`diff blocks. riff keeps them pending, shown
"with opencode", until the thread ends; \`riff edits list --json\` lists
them with \`opencode.thread\` set to this thread.

- **"…from the review"** (a PR): in this checkout, at the PR's current
  head, apply every block, build, and run the tests the changed files
  affect. Only when all of it is green, commit and push: this thread is
  the reviewer asking for that push, the one exception to never pushing
  unasked, and it covers these edits only. React ✅ and reply one line:
  the commit id and "tests green". riff drops the edits once the head it
  loads carries them.
- **"…in the working copy"** (local changes): the edits are already in
  the files. Build and run the affected tests there; change, commit and
  push nothing. React ✅ and reply "tests green".
- A block that does not apply, a build that breaks or a test that fails:
  push nothing, react ❌ and reply one line saying what failed. riff hands
  the edits back to the reviewer as plain pending edits.

## Showing riff

\`\`\`sh
riff open <pr-url> [file[:line]]   # the PR, or that line of it
riff open                          # this workspace: its PR if all pushed, else local
\`\`\`

shows riff in the riff that already has the PR open, otherwise in a new
tmux window to the left of this one, in this directory. \`riff open\` alone
decides from the workspace it runs in: its PR when everything is pushed and
the bookmark or branch has an open one, otherwise the local changes against
trunk. Run it from the workspace the work is in. Use it to point the
reviewer at what a thread is about, and when the user asks:

- "open in riff": plain \`riff open\`; riff decides.
- "open pr": \`riff open <url of that PR>\`. Without one in the
  conversation, find the PR of the current bookmark or branch with
  \`gh pr list --head <bookmark> --json url\` (or \`gh pr view --json url\`).
`

/** Write the skill into the user's opencode config and return the path written. */
export function installOpencodeSkill(home: string = homedir()): string {
  const path = join(home, OPENCODE_SKILL_RELATIVE_PATH)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, RIFF_THREADS_SKILL, "utf8")
  return path
}
