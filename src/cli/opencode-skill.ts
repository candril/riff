/**
 * The opencode skill for the lead session riff sends agent threads to
 * (spec 121). riff has no slash command in opencode: `@opencode` in a riff
 * thread is the only trigger, and this skill is how the lead knows what such
 * a message wants. It is the riff-threads skill, not riff-comments: those are
 * local review notes for a Claude session, these are live threads.
 */

import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const OPENCODE_SKILL_RELATIVE_PATH = join(".config", "opencode", "skills", "riff-threads", "SKILL.md")

export const RIFF_THREADS_SKILL = `---
name: riff-threads
description: Handle messages riff sends from its agent threads — prompts that carry a riff thread id, written by a reviewer with @opencode on a line of a pull request. Use whenever a message names a riff thread, asks for a fix on a PR line from riff, or asks to push from a riff thread.
---

# riff agent threads

riff is a code review tool. A reviewer writes \`@opencode\` in a thread on a
line of a pull request, and riff sends that thread to this session as a
prompt. The prompt carries the thread's id, the anchor (file and line) and
the whole thread so far. There is no slash command: a message from riff is
the only way in.

## One subagent per thread

Hand each riff thread message to its own subagent. Do the work there, not in
this session.

- The subagent's title must contain the thread id as a whole token, e.g.
  \`riff thread 3f9c2a1e: fix null check\`. riff finds the subagent by that id
  in its title and shows its progress in the thread; a title without it, or
  with the id glued to other letters or digits, leaves the thread stuck at
  queued.
- A later message for the same thread id goes to a new subagent titled the
  same way, with the thread as riff sent it.
- Never put two threads in one subagent.

## One edit at a time

Subagents may read, search and explore in parallel. Only one of them edits
the workspace at a time; the others wait until it is done before they
change a file. Tell each subagent which one it is.

## What a subagent ends with

The subagent's final message is what riff shows in the thread. Keep it
short: what was found or changed, and which files. No transcript, no tool
log, no restating the request.

A subagent that made a fix ends by offering to push, with the word "push",
e.g. "Fixed in src/a.ts. Want me to push?". It never pushes on its own.

## Pushing

Never push unasked. When asked to push, in this session or with
"@opencode push" from a riff thread, push everything that is ready: every
finished fix, not only the one in that thread. riff reloads the PR when it
sees the push.

## Reading and answering threads

\`\`\`sh
riff threads list [--json]              # id, anchor, state, last message
riff threads reply <id> "<text>"        # answer a thread
riff threads resolve <id>               # mark it resolved
riff threads new <file:line> "<text>"   # start a thread on a line
\`\`\`

Everything written here shows in riff as from opencode. Each takes
\`--pr <url|owner/repo#N>\`; without it, the PR of the checkout's branch. An
\`<id>\` may be shortened to any prefix only one thread starts with. Use
\`new\` to raise something on a line the reviewer should see; a subagent's
final message already lands in its thread, so it needs no \`reply\`.

## Showing riff

\`\`\`sh
riff open <pr-url> [file[:line]]
\`\`\`

shows riff on the PR, or on that line of it: in the riff that already has
the PR open, otherwise in a new tmux window in this session. Use it to point
the reviewer at what a thread is about.
`

/** Write the skill into the user's opencode config and return the path written. */
export function installOpencodeSkill(home: string = homedir()): string {
  const path = join(home, OPENCODE_SKILL_RELATIVE_PATH)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, RIFF_THREADS_SKILL, "utf8")
  return path
}
