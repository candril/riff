import { afterEach, expect, test } from "bun:test"
import type { CommentsContext } from "../features/comments"
import type { ConversationGitHub } from "../features/inline-comment-overlay/conversation-send"
import type { PrOperationsContext } from "../features/pr-operations"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { COMPOSER_DIFF } from "../testing/composer-keys"
import { conversationComments, prInfo } from "../testing/pr-info"
import { getInlineCommentOverlayDisplayOrder } from "../state"

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

/** The PR's all-files panel opened with Ctrl-t, its conversation dana's comment and a deploy bot's. */
async function panel() {
  app = await mountApp(COMPOSER_DIFF, { width: 140, height: 30 })
  app.show({ appMode: "pr", prInfo: prInfo("", { conversationComments: conversationComments() }), comments: [] })
  const posted: string[] = []
  const settled: number[] = []
  const github: ConversationGitHub = {
    post: async (_owner, _repo, number, body) => (posted.push(`#${number} ${body}`), { success: true }),
    update: async () => ({ success: true }),
    remove: async () => ({ success: true }),
  }
  const mounted = app
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    commentsContext: { getCachedCurrentUser: () => "me" } as unknown as CommentsContext,
    prOperationsContext: { settlePrInfo: (pr: { number: number }) => void settled.push(pr.number) } as unknown as PrOperationsContext,
    conversationGitHub: github,
    // A toast clears seconds on, long after this app is gone; drawing it then would land in another test.
    render: () => {
      if (!mounted.setup.renderer.isDestroyed) mounted.render()
    },
  })
  await app.frame()
  app.setup.mockInput.pressKey("t", { ctrl: true })
  await app.frame()
  return { app, keys, posted, settled }
}

test("the all-files panel opens on the PR's conversation, without the bot, ahead of the code", async () => {
  const { app } = await panel()
  const frame = await app.frame()
  expect(frame).toContain("PR conversation")
  expect(frame).toContain("PR comment  @dana")
  expect(frame).toContain("I tried this on staging")
  expect(frame).not.toContain("Deployed to the preview environment")
  expect(getInlineCommentOverlayDisplayOrder(app.ctx.getState()).map((c) => c.id)).toEqual(["conversation-501"])
})

test("on it, the diff cursor stays where it was", async () => {
  const { app, keys } = await panel()
  const before = keys.vimState().line
  await app.setup.mockInput.typeText("j")
  await app.setup.mockInput.typeText("k")
  expect(keys.vimState().line).toBe(before)
})

test("r and Enter post a reply quoting the comment, and the PR info settles", async () => {
  const { app, posted, settled } = await panel()
  await app.setup.mockInput.typeText("r")
  await app.frame()
  expect(app.ctx.getState().inlineCommentOverlay).toMatchObject({ mode: "compose", conversation: true })
  expect(await app.frame()).toContain("Reply to the conversation")

  app.setup.mockInput.pressEnter()
  await app.frame()
  await Promise.resolve()
  expect(posted).toHaveLength(1)
  expect(posted[0]).toStartWith("#1259 > I tried this on `staging`")
  expect(settled).toEqual([1259])
  expect(app.ctx.getState().inlineCommentOverlay.mode).toBe("view")
})
