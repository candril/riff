/**
 * The agent composer's `/` (spec 121): typed as a message's first
 * character it offers `/opencode` and its alias `/oc`. With a session
 * linked they ask it; without one they offer to start one, which riff
 * asks about before it does anything.
 */

import { atRowSpans, clampSelection, filterAtMatches, keyOf, type AtPicker, type AtPickerRow } from "../../components/at-picker"
import { theme } from "../../theme"
import type { MentionPickerState } from "../inline-comment-overlay/composer-pickers-state"
import { OPENCODE_COMMANDS } from "./route"

interface SlashCommand extends AtPickerRow {
  keys: string[]
}

function commands(linked: boolean): SlashCommand[] {
  return OPENCODE_COMMANDS.map((text) => ({
    text,
    keys: [text.slice(1)],
    detail: text === "/oc" ? "alias of /opencode" : linked ? "ask the PR's opencode session" : "start session",
  }))
}

/** The commands a typed `/<query>` matches; `linked` only changes what they say they do. */
export function slashMatches(query: string, linked: boolean): SlashCommand[] {
  return filterAtMatches(commands(linked), query, (command) => command.keys).map(({ item }) => item)
}

/**
 * The `/<query>` the cursor ends, when it is the message's first word and
 * a command matches it; null otherwise, so the picker never opens on a
 * `/` it has nothing for.
 */
export function slashTrigger(text: string, cursorOffset: number, linked: boolean): { query: string; atOffset: number } | null {
  const typed = /^\/(\S*)$/.exec(text.slice(0, cursorOffset))
  if (!typed || slashMatches(typed[1]!, linked).length === 0) return null
  return { query: typed[1]!, atOffset: 0 }
}

/** The list the composer draws while a command is typed, or null while none is. */
export function slashPicker(linked: boolean, session: MentionPickerState | null): AtPicker | null {
  if (!session) return null
  const found = filterAtMatches(commands(linked), session.query, (command) => command.keys)
  if (found.length === 0) return null
  return {
    kind: "rows",
    title: "/command",
    accent: theme.blue,
    rows: found.map(({ item: { text, detail, keys }, field, positions }) => ({ text, detail, spans: atRowSpans(text, keyOf(keys, field), positions) })),
    selected: clampSelection(session.selectedIndex, found.length),
  }
}
