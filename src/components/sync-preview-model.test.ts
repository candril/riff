import { test, expect, describe } from "bun:test"
import { gatherSyncItems, type SyncItem } from "./sync-items"
import { syncPreviewModel } from "./sync-preview-model"
import type { Comment } from "../types"
import type { Edit } from "../features/edits/types"

function comment(id: string, extra: Partial<Comment> = {}): Comment {
  return {
    id,
    filename: "src/greet.ts",
    line: 3,
    side: "RIGHT",
    body: "x",
    createdAt: "2026-01-10T10:00:00Z",
    status: "local",
    ...extra,
  }
}

const IDLE = { loading: false }
const kinds = (items: SyncItem[]) => items.map((i) => `${i.type}:${i.comment.id}`)

describe("gatherSyncItems", () => {
  test("an edit needs a synced comment with a local edit and a GitHub id", () => {
    const items = gatherSyncItems([
      comment("ok", { status: "synced", githubId: 1, localEdit: "new" }),
      comment("no-edit", { status: "synced", githubId: 2 }),
      comment("no-id", { status: "synced", localEdit: "new" }),
      comment("pending", { status: "pending", githubId: 3, localEdit: "new" }),
    ])
    expect(kinds(items)).toEqual(["edit:ok"])
    expect(items[0]!.newBody).toBe("new")
  })

  test("a reply needs a parent GitHub knows", () => {
    const synced = comment("p", { status: "synced", githubId: 7 })
    const local = comment("q")
    const items = gatherSyncItems([
      synced,
      local,
      comment("r1", { inReplyTo: "p" }),
      comment("r2", { inReplyTo: "q" }),
      comment("r3", { inReplyTo: "gone" }),
    ])
    expect(kinds(items)).toEqual(["new:q", "reply:r1"])
    expect(items[1]!.parent).toBe(synced)
  })

  test("new means a local top-level comment", () => {
    const items = gatherSyncItems([comment("a"), comment("b", { status: "synced", githubId: 1 }), comment("c", { status: "pending" })])
    expect(kinds(items)).toEqual(["new:a"])
  })

  test("a thread resolved locally contributes nothing", () => {
    const root = comment("root", { isThreadResolved: true })
    expect(gatherSyncItems([root, comment("r", { inReplyTo: "root" })])).toEqual([])
  })
})

const NEW: SyncItem = { type: "new", comment: comment("n", { body: "Rename this" }) }
const EDIT: SyncItem = {
  type: "edit",
  comment: comment("e", { line: 8, status: "synced", githubId: 9, body: "Off by one" }),
  newBody: "Off by two",
}
const REPLY: SyncItem = {
  type: "reply",
  comment: comment("r", { line: 12, body: "Agreed", inReplyTo: "p" }),
  parent: comment("p", { status: "synced", githubId: 7, author: "octo" }),
}

describe("syncPreviewModel", () => {
  test("puts new comments, edits and replies in that order, counted in their titles", () => {
    const model = syncPreviewModel([REPLY, NEW, EDIT, NEW], IDLE)
    expect(model.sections.map((s) => s.title)).toEqual(["New Comments (2)", "Edited Comments (1)", "Replies (1)"])
  })

  test("a new comment is one added line, an edit a removed and an added one, a reply a plain line to its author", () => {
    const [added, edited, replied] = syncPreviewModel([NEW, EDIT, REPLY], IDLE).sections.map((s) => s.cards[0])
    expect(added).toEqual({ location: "src/greet.ts:3", lines: [{ sign: "+", text: "Rename this", tone: "added" }] })
    expect(edited).toEqual({
      location: "src/greet.ts:8",
      lines: [
        { sign: "-", text: "Off by one", tone: "removed" },
        { sign: "+", text: "Off by two", tone: "added" },
      ],
    })
    expect(replied).toEqual({ location: "src/greet.ts:12", replyTo: "octo", lines: [{ text: "Agreed", tone: "plain" }] })
  })

  test("leaves the keys it has no value for out, rather than undefined", () => {
    const [added, , replied] = syncPreviewModel([NEW, EDIT, REPLY], IDLE).sections.map((s) => s.cards[0]!)
    expect("replyTo" in added!).toBe(false)
    expect("sign" in replied!.lines[0]!).toBe(false)
  })

  test("a reply to a comment with no author answers @unknown", () => {
    const anonymous = { ...REPLY, parent: comment("p", { status: "synced", githubId: 7 }) }
    expect(syncPreviewModel([anonymous], IDLE).sections[0]!.cards[0]!.replyTo).toBe("unknown")
  })

  test("cuts a body to 59 characters and an ellipsis past 60, and keeps only its first line", () => {
    const body = (text: string) => syncPreviewModel([{ type: "new", comment: comment("n", { body: text }) }], IDLE).sections[0]!.cards[0]!.lines[0]!.text
    expect(body("a".repeat(60))).toBe("a".repeat(60))
    expect(body("a".repeat(61))).toBe("a".repeat(59) + "…")
    expect(body("First line\nsecond line")).toBe("First line")
    expect(body("  padded  ")).toBe("padded")
  })

  test("with nothing to sync there are no sections and no button", () => {
    expect(syncPreviewModel([], IDLE)).toEqual({ sections: [], footer: { status: { kind: "none" }, button: null } })
  })

  test("the button counts the changes, in the singular for one", () => {
    expect(syncPreviewModel([NEW], IDLE).footer.button).toBe("Sync 1 change")
    expect(syncPreviewModel([NEW, EDIT, REPLY], IDLE).footer.button).toBe("Sync 3 changes")
  })

  test("the footer says it is syncing while it is", () => {
    expect(syncPreviewModel([NEW], { loading: true }).footer.status).toEqual({ kind: "loading" })
    expect(syncPreviewModel([NEW], IDLE).footer.status).toEqual({ kind: "none" })
  })
})

describe("the sync preview's code edits (spec 122)", () => {
  const edit = (id: string, path: string, startLine: number, before: string[], after: string[], extra: Partial<Edit> = {}): Edit => ({
    id,
    kind: "pending",
    path,
    base: "h",
    startLine,
    endLine: startLine + before.length - 1,
    before,
    after,
    beforeHash: "x",
    capture: "c",
    created: "2026-12-15T10:00:00Z",
    state: { kind: "pending" },
    ...extra,
  })
  const NEW = comment("n", { body: "Rename this" })

  test("one card per file, hunks in line order under their range, a failed one marked ✗, hand edits left out", () => {
    const model = syncPreviewModel([], {
      loading: false,
      edits: [
        edit("b", "src/a.ts", 9, ["  return a > b"], ["  return a >= b"]),
        edit("a", "src/a.ts", 2, ["x", "y"], [], { state: { kind: "failed", reason: "does not apply" } }),
        { ...edit("i", "src/b.ts", 4, [], ["// new"]), endLine: 3 },
        edit("h", "src/c.ts", 1, ["q"], ["Q"], { kind: "hand" }),
      ],
    })
    expect(model.sections).toEqual([
      {
        title: "Edits (3)",
        cards: [
          {
            location: "src/a.ts",
            lines: [
              { text: ":2–3  ✗ does not apply", tone: "failed" },
              { sign: "-", text: "x", tone: "removed" },
              { sign: "-", text: "y", tone: "removed" },
              { text: ":9", tone: "muted" },
              { sign: "-", text: "  return a > b", tone: "removed" },
              { sign: "+", text: "  return a >= b", tone: "added" },
            ],
          },
          { location: "src/b.ts", lines: [{ text: "below :3", tone: "muted" }, { sign: "+", text: "// new", tone: "added" }] },
        ],
      },
    ])
    expect(model.footer).toEqual({ status: { kind: "none" }, button: "Apply 3 edits", hint: "o ✗ to opencode · v hand to opencode" })
  })

  test("an edit drift lost is listed as not applying, and `o` is hinted on the Edits section", () => {
    const options = { loading: false, edits: [edit("l", "a.ts", 4, ["gone"], ["G"])], lost: new Set(["l"]) }
    const model = syncPreviewModel([], options)
    expect(model.sections[0]!.cards[0]!.lines[0]).toEqual({ text: ":4  ✗ does not apply: its lines are gone from the head", tone: "failed" })
    expect(model.footer.hint).toBe("o ✗ to opencode · v hand to opencode")
    const withComments = syncPreviewModel(gatherSyncItems([NEW]), { ...options, focus: "edits" })
    expect(withComments.footer.hint).toBe("tab comments / edits · o ✗ to opencode · v hand to opencode")
    expect(syncPreviewModel(gatherSyncItems([NEW]), options).footer.hint).toBe("tab comments / edits")
    expect(syncPreviewModel([], { ...options, lost: new Set() }).footer.hint).toBe("v hand to opencode")
  })

  test("an edit with opencode is listed as such, never ✗, and neither Apply nor v takes it again", () => {
    const handed = edit("w", "a.ts", 4, ["gone"], ["G"], { opencode: { thread: "t1" }, state: { kind: "failed", reason: "x" } })
    const model = syncPreviewModel([], { loading: false, edits: [handed, edit("p", "a.ts", 9, ["q"], ["Q"])], lost: new Set(["w"]) })
    expect(model.sections[0]!.title).toBe("Edits (2)")
    expect(model.sections[0]!.cards[0]!.lines[0]).toEqual({ text: ":4  ✎ with opencode", tone: "muted" })
    expect(model.footer).toEqual({ status: { kind: "none" }, button: "Apply 1 edit", hint: "v hand to opencode" })
    const all = syncPreviewModel([], { loading: false, edits: [handed] })
    expect(all.footer).toEqual({ status: { kind: "none" }, button: null })
  })

  test("a long hunk shows its first lines and counts the rest", () => {
    const model = syncPreviewModel([], { loading: false, edits: [edit("l", "a.ts", 1, [], Array.from({ length: 12 }, (_, i) => `l${i}`))] })
    const lines = model.sections[0]!.cards[0]!.lines
    expect(lines).toHaveLength(9)
    expect(lines.at(-1)).toEqual({ text: "… 5 more lines", tone: "muted" })
  })

  test("with comments too, focus picks what Enter sends, the focused title is marked, and Tab is hinted", () => {
    const options = { loading: false, edits: [edit("a", "a.ts", 1, ["q"], ["Q"])] }
    const comments = syncPreviewModel(gatherSyncItems([NEW]), options)
    expect(comments.sections.map((s) => [s.title, s.focused])).toEqual([
      ["New Comments (1)", true],
      ["Edits (1)", false],
    ])
    expect(comments.footer).toEqual({ status: { kind: "none" }, button: "Sync 1 change", hint: "tab comments / edits" })
    const edits = syncPreviewModel(gatherSyncItems([NEW]), { ...options, focus: "edits" })
    expect(edits.sections.map((s) => s.focused)).toEqual([false, true])
    expect(edits.footer.button).toBe("Apply 1 edit")
  })

  test("an apply's step takes the status line, cut to the room the button leaves, and greys the button", () => {
    const model = syncPreviewModel([], {
      loading: false,
      edits: [edit("a", "a.ts", 1, ["q"], ["Q"])],
      applying: true,
      status: { tone: "progress", text: "fetching in " + "/very/long/path".repeat(8) },
    })
    expect(model.footer.busy).toBe(true)
    expect(model.footer.status).toMatchObject({ kind: "apply", tone: "progress" })
    const text = (model.footer.status as { text: string }).text
    expect(text.length).toBe(76 - "Apply 1 edit".length - 5)
    expect(text.endsWith("…")).toBe(true)
  })
})
