import { describe, expect, test } from "bun:test"
import { colors, theme } from "../theme"
import type { Comment } from "../types"
import { code, mappingOf } from "./fixtures"
import { commentSigns } from "./signs"
import { withAgentThreads } from "../features/agent-threads/adapter"
import type { AgentThread } from "../features/agent-threads/types"

const comment = (line: number, side: Comment["side"], extra: Partial<Comment> = {}): Comment => ({
  id: `${side}${line}`,
  filename: code.filename,
  line,
  side,
  body: "why?",
  createdAt: "2026-01-01T00:00:00.000Z",
  status: "local",
  ...extra,
})

describe("commentSigns", () => {
  const mapping = mappingOf({}, [code])
  const lineOf = (type: string, lineNum: number) =>
    mapping.allLines.findIndex(
      (line) => line.type === type && (type === "deletion" ? line.oldLineNum : line.newLineNum) === lineNum
    )

  const colourOf = (extra: Partial<Comment>) =>
    commentSigns(mapping, [comment(1, "RIGHT", extra)]).get(lineOf("context", 1))?.color

  test("a resolved thread is dim whatever its status", () => {
    expect(colourOf({ status: "synced", isThreadResolved: true })).toBe(colors.commentResolved)
  })

  test("each status has its colour, and a synced comment with an unsent edit reads as pending", () => {
    expect(colourOf({})).toBe(theme.blue)
    expect(colourOf({ status: "pending" })).toBe(theme.yellow)
    expect(colourOf({ status: "synced" })).toBe(theme.green)
    expect(colourOf({ status: "synced", localEdit: "edit" })).toBe(theme.yellow)
  })

  test("a removed and an added line carry their sign in their own half", () => {
    const signs = commentSigns(mapping, [comment(2, "LEFT"), comment(2, "RIGHT", { status: "synced" })])
    expect(signs.get(lineOf("deletion", 2))).toEqual({ color: theme.blue, side: "left", glyph: "●" })
    expect(signs.get(lineOf("addition", 2))).toEqual({ color: theme.green, side: "right", glyph: "●" })
  })

  test("a context line is in both halves, so the comment's side picks one", () => {
    expect(commentSigns(mapping, [comment(1, "LEFT")]).get(lineOf("context", 1))?.side).toBe("left")
    expect(commentSigns(mapping, [comment(3, "RIGHT")]).get(lineOf("context", 3))?.side).toBe("right")
  })

  test("a comment on a line the diff does not show has no sign", () => {
    expect(commentSigns(mapping, [comment(40, "RIGHT")]).size).toBe(0)
  })

  describe("agent threads", () => {
    const thread = (line: number, fields: Partial<AgentThread> = {}): AgentThread => ({
      id: `agent${line}`,
      anchor: { filename: code.filename, line, side: "RIGHT" },
      resolved: false,
      state: "working",
      summary: null,
      messages: [{ author: "you", at: "2026-01-01T00:00:00.000Z", body: "fix it" }],
      ...fields,
    })

    test("an agent thread's sign is a mauve diamond, a comment's a dot", () => {
      const signs = commentSigns(mapping, withAgentThreads([comment(1, "RIGHT")], [thread(3)]))
      expect(signs.get(lineOf("context", 3))).toEqual({ color: theme.mauve, side: "right", glyph: "◆" })
      expect(signs.get(lineOf("context", 1))?.glyph).toBe("●")
    })

    test("a resolved agent thread is dim", () => {
      expect(commentSigns(mapping, withAgentThreads([], [thread(3, { resolved: true })])).get(lineOf("context", 3))?.color).toBe(colors.commentResolved)
    })

    test("a comment's sign wins on a line both share, whichever comes first", () => {
      const human = comment(3, "RIGHT")
      const signs = commentSigns(mapping, [...withAgentThreads([], [thread(3)]), human])
      expect(signs.get(lineOf("context", 3))).toEqual({ color: theme.blue, side: "right", glyph: "●" })
      expect(commentSigns(mapping, withAgentThreads([human], [thread(3)])).get(lineOf("context", 3))?.glyph).toBe("●")
    })

    test("the review's comments are left as they were: agent threads join only the list the signs read", () => {
      const comments = [comment(1, "RIGHT")]
      const signed = withAgentThreads(comments, [thread(3)])
      expect(comments).toHaveLength(1)
      expect(signed).toHaveLength(2)
      expect(withAgentThreads(comments, [])).toBe(comments)
    })
  })
})
