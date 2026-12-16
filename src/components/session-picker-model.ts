import { homedir } from "node:os"
import { theme } from "../theme"
import type { SessionReason } from "../providers/opencode/cardo"
import type { SessionPickerSnapshot } from "../features/agent-threads/session-picker-state"
import { timeAgo } from "./feed-model"
import { pickerModel, type PickerModel, type PickerRow } from "./picker-window"

export interface SessionPickerRow extends PickerRow {
  title: string
  titleFg: string
  /** Where it works, or where a new one would start. */
  where: string
  whereFg: string
  age: string
  why: string
  whyFg: string
}

export interface SessionPickerModel extends PickerModel<SessionPickerRow> {
  note: string
}

const REASON_TEXT: Record<SessionReason, string> = {
  created: "created the PR",
  mentioned: "mentioned the PR",
  branch: "on the PR's branch",
  directory: "in this checkout",
  cardo: "cardo's pick",
}

const NEW_ID = "new-session"

export function shortenHome(path: string, home = homedir()): string {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path
}

/**
 * The sessions `/opencode` could go to, best first, and "New session" last,
 * which is all there is while they are still being looked up.
 */
export function sessionPickerModel(snapshot: SessionPickerSnapshot, height: number, now: number, home = homedir()): SessionPickerModel {
  const sessions = snapshot.candidates ?? []
  const entries = [...sessions.map((session) => ({ kind: "session" as const, session })), { kind: "new" as const }]
  const model = pickerModel(
    entries,
    snapshot.selectedIndex,
    height,
    { title: snapshot.title, hints: ["enter", "esc riff's agent"], empty: null },
    (entry, selected): SessionPickerRow => {
      if (entry.kind === "new") {
        return {
          id: NEW_ID,
          selected,
          title: "New session",
          titleFg: theme.green,
          where: snapshot.newLabel,
          whereFg: selected ? theme.text : theme.subtext1,
          age: "",
          why: "",
          whyFg: theme.overlay0,
        }
      }
      const { session } = entry
      const current = session.sessionID === snapshot.currentId
      const reasons = session.reasons.map((reason) => REASON_TEXT[reason])
      return {
        id: session.sessionID,
        selected,
        title: `${current ? "● " : ""}${session.title || session.sessionID}`,
        titleFg: current ? theme.green : selected ? theme.text : theme.subtext1,
        where: shortenHome(session.directory, home),
        whereFg: selected ? theme.subtext0 : theme.overlay1,
        age: session.updated ? timeAgo(new Date(session.updated).toISOString(), now) : "",
        why: (current ? ["linked now", ...reasons] : reasons).join(", "),
        whyFg: theme.peach,
      }
    }
  )
  const note =
    snapshot.candidates === null
      ? "Looking for sessions…"
      : sessions.length === 0
        ? "No session found for this review"
        : "/opencode goes to the session you pick, from now on"
  return { ...model, note }
}
