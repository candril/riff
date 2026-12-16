import { describe, test, expect } from "bun:test"
import { sessionPickerModel, shortenHome } from "./session-picker-model"
import type { SessionCandidate } from "../providers/opencode/cardo"
import type { SessionPickerSnapshot } from "../features/agent-threads/session-picker-state"
import { theme } from "../theme"

const TALL = 60
const NOW = Date.UTC(2026, 0, 1, 12)
const HOME = "/Users/me"

const work: SessionCandidate = {
  sessionID: "ses_work",
  directory: "/Users/me/agents/repo-spec",
  service: "http://127.0.0.1:4096",
  title: "Spec work",
  updated: NOW - 2 * 3600_000,
  reasons: ["branch", "mentioned"],
}
const chat: SessionCandidate = {
  sessionID: "ses_chat",
  directory: "/srv/repo",
  service: "http://127.0.0.1:4096",
  title: "",
  updated: 0,
  reasons: ["cardo"],
}

function snapshot(over: Partial<SessionPickerSnapshot> = {}): SessionPickerSnapshot {
  return { title: "opencode session for #12", newLabel: "~/agents/repo-pr-12", candidates: [work, chat], selectedIndex: 0, ...over }
}

describe("sessionPickerModel", () => {
  test("lists the sessions best first with why, where and how long ago, and New session last", () => {
    const model = sessionPickerModel(snapshot(), TALL, NOW, HOME)
    expect(model).toMatchObject({ title: "opencode session for #12", count: "1/3", hints: ["enter", "esc riff's agent"], empty: null })
    expect(model.rows).toEqual([
      {
        id: "ses_work",
        selected: true,
        title: "Spec work",
        titleFg: theme.text,
        where: "~/agents/repo-spec",
        whereFg: theme.subtext0,
        age: "2h",
        why: "on the PR's branch, mentioned the PR",
        whyFg: theme.peach,
      },
      {
        id: "ses_chat",
        selected: false,
        title: "ses_chat",
        titleFg: theme.subtext1,
        where: "/srv/repo",
        whereFg: theme.overlay1,
        age: "",
        why: "cardo's pick",
        whyFg: theme.peach,
      },
      {
        id: "new-session",
        selected: false,
        title: "New session",
        titleFg: theme.green,
        where: "~/agents/repo-pr-12",
        whereFg: theme.subtext1,
        age: "",
        why: "",
        whyFg: theme.overlay0,
      },
    ])
    expect(model.note).toBe("/opencode goes to the session you pick, from now on")
  })

  test("while the lookup runs only New session is there, selected", () => {
    const model = sessionPickerModel(snapshot({ candidates: null }), TALL, NOW, HOME)
    expect(model.rows.map((row) => [row.title, row.selected])).toEqual([["New session", true]])
    expect(model.note).toBe("Looking for sessions…")
  })

  test("says so when nothing was found", () => {
    const model = sessionPickerModel(snapshot({ candidates: [] }), TALL, NOW, HOME)
    expect(model.rows.map((row) => row.id)).toEqual(["new-session"])
    expect(model.note).toBe("No session found for this review")
  })

  test("marks the session /opencode goes to now, wherever the selection is", () => {
    const rows = sessionPickerModel(snapshot({ currentId: "ses_chat" }), TALL, NOW, HOME).rows
    expect(rows[1]).toMatchObject({ title: "● ses_chat", titleFg: theme.green, why: "linked now, cardo's pick", selected: false })
    expect(rows[0]).toMatchObject({ title: "Spec work", why: "on the PR's branch, mentioned the PR" })
  })

  test("the selection moves to New session", () => {
    const rows = sessionPickerModel(snapshot({ selectedIndex: 2 }), TALL, NOW, HOME).rows
    expect(rows.map((row) => row.selected)).toEqual([false, false, true])
    expect(rows[2]!.whereFg).toBe(theme.text)
  })
})

test("shortenHome writes the home directory as ~, and only a whole segment of it", () => {
  expect(shortenHome("/Users/me/x", HOME)).toBe("~/x")
  expect(shortenHome("/Users/me", HOME)).toBe("~")
  expect(shortenHome("/Users/meier/x", HOME)).toBe("/Users/meier/x")
  expect(shortenHome("/Users/me/x", "")).toBe("/Users/me/x")
})
