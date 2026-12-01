import { afterEach, expect, test } from "bun:test"
import { mountApp } from "../testing/app-render"
import { ctrl, escape, keysOn, openChat } from "../testing/chat-keys"
import { COMPOSER_DIFF } from "../testing/composer-keys"
import { isVisualMode } from "../vim-diff/cursor-state"

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

/** The diff with focus, the thread panel open beside it and the chat column too. */
async function bothOpen() {
  app = await mountApp(COMPOSER_DIFF, { width: 160, height: 30 })
  const mounted = app
  const keys = keysOn(mounted, { getCommentScope: mounted.ctx.split.commentScope })
  await app.frame()
  ctrl(app, "t")
  openChat(app)
  app.show({ focusedPanel: "diff" })
  await app.frame()
  expect(app.ctx.getState().inlineCommentOverlay.open).toBe(true)
  expect(app.chatColumnState.open()).toBe(true)
  return { app, keys }
}

test("Esc in the diff closes the thread panel, then the chat column, though neither has the focus", async () => {
  const { app } = await bothOpen()
  await escape(app)
  expect(app.ctx.getState().inlineCommentOverlay.open).toBe(false)
  expect(app.chatColumnState.open()).toBe(true)

  await escape(app)
  expect(app.chatColumnState.open()).toBe(false)
  expect(app.ctx.getState().focusedPanel).toBe("diff")
})

test("visual mode is left first, the panels kept", async () => {
  const { app, keys } = await bothOpen()
  app.setup.mockInput.pressKey("v")
  expect(isVisualMode(keys.vimState())).toBe(true)
  await escape(app)
  expect(isVisualMode(keys.vimState())).toBe(false)
  expect(app.ctx.getState().inlineCommentOverlay.open).toBe(true)
  expect(app.chatColumnState.open()).toBe(true)
})
