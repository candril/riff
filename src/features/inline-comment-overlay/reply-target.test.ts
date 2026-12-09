import { describe, expect, test } from "bun:test"
import { createInitialState, openInlineCommentOverlay, startInlineCompose, startInlineEdit, type AppState } from "../../state"
import type { Comment } from "../../types"
import { replyTargetOf } from "./reply-target"

const comment = (id: string, fields: Partial<Comment> = {}): Comment => ({
  id,
  filename: "src/greet.ts",
  line: 3,
  side: "RIGHT",
  body: id,
  createdAt: `2026-01-01T00:00:0${id.length}Z`,
  status: "synced",
  author: "ana",
  ...fields,
})

const COMMENTS = [comment("t"), comment("tr", { inReplyTo: "t" }), comment("trr", { inReplyTo: "t" }), comment("other", { line: 9 })]

function panel(patch: Partial<AppState> = {}): AppState {
  const base = { ...createInitialState([], [], "test", ""), comments: COMMENTS, ...patch }
  return openInlineCommentOverlay(base, "src/greet.ts", 3, "RIGHT", "view")
}

describe("the thread a reply answers", () => {
  test("is the one the composer was opened on, by its first comment and its last", () => {
    const target = replyTargetOf(startInlineCompose(panel(), "", { replyTo: "t" }))
    expect(target?.root.id).toBe("t")
    expect(target?.last.id).toBe("trr")
  })

  test("is found though the panel's filter leaves it out", () => {
    const state = startInlineCompose(panel(), "", { replyTo: "t" })
    const filtered = { ...state, inlineCommentOverlay: { ...state.inlineCommentOverlay, filter: "no such text" } }
    expect(replyTargetOf(filtered)?.root.id).toBe("t")
  })

  test("is none for a new comment, an edit, or a panel that is only read", () => {
    expect(replyTargetOf(panel())).toBeNull()
    expect(replyTargetOf(startInlineCompose(panel()))).toBeNull()
    expect(replyTargetOf(startInlineEdit(panel(), "tr", "tr"))).toBeNull()
  })

  test("is none for a reply to the PR's conversation, which has no threads", () => {
    expect(replyTargetOf(startInlineCompose(panel(), "", { replyTo: "t", conversation: true }))).toBeNull()
  })

  test("is none once the thread is gone", () => {
    expect(replyTargetOf(startInlineCompose(panel(), "", { replyTo: "gone" }))).toBeNull()
  })
})
