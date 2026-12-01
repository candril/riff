import { describe, expect, test } from "bun:test"
import {
  createInitialState,
  getInlineCommentOverlayDisplayOrder,
  openInlineCommentOverlay,
  setInlineCommentInput,
  startInlineCompose,
  startInlineEdit,
  type AppState,
} from "../../state"
import { conversationComments, prInfo } from "../../testing/pr-info"
import { createToastState } from "../toast/state"
import { createCommentDraftsState } from "./drafts-state"
import { deleteConversationComment, sendConversationDraft, type ConversationGitHub } from "./conversation-send"

type Answer = { success: boolean; error?: string }

/** The all-files panel of a PR whose conversation holds dana's comment, as `me`. */
function panel(answer: Answer = { success: true }) {
  const comments = [...conversationComments(), { ...conversationComments()[0]!, id: 503, author: "me", body: "mine" }]
  const base: AppState = {
    ...createInitialState([], [], "test", ""),
    appMode: "pr",
    prInfo: prInfo("", { conversationComments: comments }),
  }
  let state = openInlineCommentOverlay(base, "", 0, "RIGHT")
  const sent: string[] = []
  const settled: number[] = []
  const github: ConversationGitHub = {
    post: async (_owner, _repo, number, body) => (sent.push(`post #${number} ${body}`), answer),
    update: async (_owner, _repo, id, body) => (sent.push(`update ${id} ${body}`), answer),
    remove: async (_owner, _repo, id) => (sent.push(`delete ${id}`), answer),
  }
  const commentDrafts = createCommentDraftsState()
  const deps = {
    getState: () => state,
    setState: (update: (s: AppState) => AppState) => void (state = update(state)),
    render: () => {},
    toast: createToastState(),
    commentDrafts,
    composerPickers: { clear: () => {} },
    settlePrInfo: (pr: { number: number }) => void settled.push(pr.number),
    github,
  }
  const set = (update: (s: AppState) => AppState) => deps.setState(update)
  return { deps, sent, settled, commentDrafts, set, state: () => state }
}

describe("sendConversationDraft", () => {
  test("a reply is posted as a new PR comment, the composer closes, its draft goes and the PR info settles", async () => {
    const p = panel()
    p.set((s) => setInlineCommentInput(startInlineCompose(s, "", { replyTo: "conversation-501", conversation: true }), "  thanks!  "))
    p.commentDrafts.remember({ replyTo: "conversation-501" }, "thanks!")

    expect(await sendConversationDraft(p.deps)).toBe(true)
    expect(p.sent).toEqual(["post #1259 thanks!"])
    expect(p.settled).toEqual([1259])
    expect(p.state().inlineCommentOverlay).toMatchObject({ mode: "view", conversation: undefined })
    expect(p.commentDrafts.on({ replyTo: "conversation-501" })).toBe("")
  })

  test("a refusal keeps the composer and what was typed", async () => {
    const p = panel({ success: false, error: "locked" })
    p.set((s) => setInlineCommentInput(startInlineCompose(s, "", { conversation: true }), "thanks!"))

    expect(await sendConversationDraft(p.deps)).toBe(false)
    expect(p.state().inlineCommentOverlay).toMatchObject({ mode: "compose", input: "thanks!", conversation: true })
    expect(p.deps.toast.current()?.message).toBe("Error: locked")
    expect(p.settled).toEqual([])
  })

  test("an edit sends the new body and shows it at once", async () => {
    const p = panel()
    p.set((s) => setInlineCommentInput(startInlineEdit(s, "conversation-503", "mine", { conversation: true }), "mine, reworded"))

    expect(await sendConversationDraft(p.deps)).toBe(true)
    expect(p.sent).toEqual(["update 503 mine, reworded"])
    expect(p.state().prInfo!.conversationComments!.find((c) => c.id === 503)!.body).toBe("mine, reworded")
  })

  test("an edit that changes nothing, a blank draft or a composer not on the conversation sends nothing", async () => {
    const unchanged = panel()
    unchanged.set((s) => setInlineCommentInput(startInlineEdit(s, "conversation-503", "mine", { conversation: true }), "mine"))
    expect(await sendConversationDraft(unchanged.deps)).toBe(false)
    expect(unchanged.state().inlineCommentOverlay.mode).toBe("view")

    const blank = panel()
    blank.set((s) => setInlineCommentInput(startInlineCompose(s, "", { conversation: true }), "   "))
    expect(await sendConversationDraft(blank.deps)).toBe(false)

    const code = panel()
    code.set((s) => setInlineCommentInput(startInlineCompose(s), "on code"))
    expect(await sendConversationDraft(code.deps)).toBe(false)

    expect([...unchanged.sent, ...blank.sent, ...code.sent]).toEqual([])
  })
})

describe("deleteConversationComment", () => {
  test("deletes it on GitHub, takes it out of the panel at once and keeps the highlight on an entry", async () => {
    const p = panel()
    const entries = getInlineCommentOverlayDisplayOrder(p.state())
    const mine = entries.find((c) => c.id === "conversation-503")!
    p.set((s) => ({ ...s, inlineCommentOverlay: { ...s.inlineCommentOverlay, highlightedIndex: entries.indexOf(mine) } }))

    expect(await deleteConversationComment(p.deps, mine)).toBe(true)
    expect(p.sent).toEqual(["delete 503"])
    expect(getInlineCommentOverlayDisplayOrder(p.state()).map((c) => c.id)).toEqual(["conversation-501"])
    expect(p.state().inlineCommentOverlay.highlightedIndex).toBe(0)
    expect(p.settled).toEqual([1259])
  })

  test("a refusal leaves it where it was", async () => {
    const p = panel({ success: false, error: "gone" })
    const mine = getInlineCommentOverlayDisplayOrder(p.state()).find((c) => c.id === "conversation-503")!
    expect(await deleteConversationComment(p.deps, mine)).toBe(false)
    expect(getInlineCommentOverlayDisplayOrder(p.state())).toContainEqual(mine)
  })
})
