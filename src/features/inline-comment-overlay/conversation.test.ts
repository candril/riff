import { describe, expect, test } from "bun:test"
import {
  createInitialState,
  getInlineCommentOverlayComments,
  openInlineCommentOverlay,
  selectFile,
  type AppState,
} from "../../state"
import { conversationComments, prInfo, reviews } from "../../testing/pr-info"
import type { Comment } from "../../types"
import { diffFile } from "../../diff-rows/fixtures"
import { conversationDivider, conversationEntries, conversationReactionTarget, quoteReply } from "./conversation"

const pr = () => prInfo("", { reviews: reviews(), conversationComments: conversationComments() })

describe("conversationEntries", () => {
  test("lists the people's comments and the reviews with a summary, oldest first", () => {
    expect(conversationEntries(pr()).map((entry) => [entry.id, entry.author])).toEqual([
      ["conversation-501", "dana"],
      ["review-PRR_carol", "carol"],
    ])
  })

  test("leaves out a bot's comment and a bot's review, a review with a blank summary and the pending one", () => {
    const info = prInfo("", {
      conversationComments: conversationComments(),
      reviews: [
        { id: "PRR_bot", author: "copilot[bot]", state: "COMMENTED", body: "Summary of changes" },
        { id: "PRR_blank", author: "alice", state: "APPROVED", body: "  " },
        { id: "PRR_mine", author: "me", state: "PENDING", body: "half written" },
      ],
    })
    expect(conversationEntries(info).map((entry) => entry.id)).toEqual(["conversation-501"])
  })

  test("an entry is on no file and no line, says what it is, and keeps the link and the reactions", () => {
    const [comment, review] = conversationEntries(pr())
    expect(comment).toMatchObject({
      filename: "",
      line: 0,
      status: "synced",
      githubUrl: "https://github.com/owner/repo/pull/1259#issuecomment-501",
      conversation: { kind: "comment", githubId: 501 },
    })
    expect(comment!.reactions).toHaveLength(2)
    expect(review!.conversation).toEqual({ kind: "review", reviewId: 104, state: "COMMENTED" })
  })

  test("hands out the same entries for the same PR info, and none without one", () => {
    const info = pr()
    expect(conversationEntries(info)).toBe(conversationEntries(info))
    expect(conversationEntries(null)).toEqual([])
  })
})

test("the divider names a comment, or a review by its verdict", () => {
  expect(conversationDivider({ kind: "comment", githubId: 1 })).toBe("─ PR comment")
  expect(conversationDivider({ kind: "review", reviewId: 1, state: "CHANGES_REQUESTED" })).toBe("─ review · changes requested")
})

test("a reaction goes to the issue comment, or to the review by its number", () => {
  const info = pr()
  expect(conversationReactionTarget(info, { kind: "comment", githubId: 501 })).toEqual({ kind: "issue-comment", githubId: 501 })
  expect(conversationReactionTarget(info, { kind: "review", reviewId: 104, state: "COMMENTED" })).toEqual({
    kind: "review",
    reviewId: 104,
    prNumber: 1259,
  })
  expect(conversationReactionTarget(info, { kind: "review", reviewId: undefined, state: "COMMENTED" })).toBeNull()
})

test("a reply quotes every line, blank ones as a bare >, and leaves a blank line to write under", () => {
  const entry = { body: "first\n\nsecond\n" } as Comment
  expect(quoteReply(entry)).toBe("> first\n>\n> second\n\n")
})

describe("the thread panel's comments", () => {
  const file = diffFile("src/greet.ts", ["@@ -1,1 +1,1 @@", "-a", "+b"])
  const code: Comment = {
    id: "code",
    filename: "src/greet.ts",
    line: 1,
    side: "RIGHT",
    body: "on code",
    createdAt: "2020-01-01T00:00:00Z",
    status: "synced",
  }
  const opened = (patch: Partial<AppState>, select = false) => {
    let state: AppState = { ...createInitialState([file], [], "test", ""), comments: [code], prInfo: pr(), ...patch }
    if (select) state = selectFile(state, 0)
    return openInlineCommentOverlay(state, "src/greet.ts", 1, "RIGHT")
  }

  test("all files, in a PR: the conversation comes first, then the code", () => {
    expect(getInlineCommentOverlayComments(opened({ appMode: "pr" })).map((c) => c.id)).toEqual([
      "conversation-501",
      "review-PRR_carol",
      "code",
    ])
  })

  test("one file, or a local review, lists the code alone", () => {
    expect(getInlineCommentOverlayComments(opened({ appMode: "pr" }, true)).map((c) => c.id)).toEqual(["code"])
    expect(getInlineCommentOverlayComments(opened({ appMode: "local" })).map((c) => c.id)).toEqual(["code"])
  })

  test("opened on a code line, the panel highlights that line's thread, past the conversation", () => {
    const state = opened({ appMode: "pr" })
    expect(state.inlineCommentOverlay.highlightedIndex).toBe(2)
  })
})
