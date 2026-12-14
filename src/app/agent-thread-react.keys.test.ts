import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { appendMessage, createThread, loadAgentThreads } from "../storage/agent-threads"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import { toggleAgentReactionOn } from "../features/agent-threads/react"
import { reactionContentFromRowId } from "../features/action-menu"
import type { ReactionContent } from "../types"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`
const SOURCE = "gh:owner/repo#7"

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-agent-react-keys-"))
  roots.push(root)
  process.env.HOME = root
})
afterEach(async () => {
  await app?.dispose()
  app = null
  process.env.HOME = home
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

/** The agent panel open and focused on a stored thread you asked and opencode answered, the picker's pick wired as app.ts wires it. */
async function agentPanel() {
  await createThread(SOURCE, { id: "t1", anchor: { filename: "src/greet.ts", line: 3, side: "RIGHT" }, message: { author: "you", at: "2026-12-14T11:00:00.000Z", body: "fix line three" } })
  await appendMessage(SOURCE, "t1", { author: "opencode", at: "2026-12-14T11:00:30.000Z", body: "Fixed. Want me to push?" })
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set(await loadAgentThreads(SOURCE))
  mounted.agentThreads.setLinkedSession("ses_1")
  const reacted: Array<{ index: number; content: ReactionContent }> = []
  const dispatch: AgentThreadDispatch = {
    toRiff() {},
    toOpencode() {},
    reactToOpencode: (_thread, index, content) => void reacted.push({ index, content }),
  }
  let toggled: Promise<void> = Promise.resolve()
  const render = () => {
    if (!mounted.setup.renderer.isDestroyed) mounted.render()
  }
  const keys = keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    agentDispatch: dispatch,
    render,
    onToggleReaction: (target, rowId) => {
      const content = reactionContentFromRowId(rowId)
      if (target.kind !== "agent-message" || !content) throw new Error(`picked ${rowId} on ${target.kind}`)
      toggled = toggleAgentReactionOn({ source: SOURCE, agentThreads: mounted.agentThreads, dispatch }, target, content).then(render)
    },
  })
  await mounted.frame()
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  const press = mounted.setup.mockInput.pressKey.bind(mounted.setup.mockInput)
  /** Picks the reaction the query finds first, and waits for it to be stored. */
  const pick = async (query: string) => {
    await mounted.setup.mockInput.typeText(query)
    await mounted.frame()
    mounted.setup.mockInput.pressEnter()
    await toggled
    return mounted.frame()
  }
  return { mounted, keys, press, pick, reacted }
}

test("+ on opencode's message opens the reaction picker on it, and a pick is stored, drawn under it and sent to opencode", async () => {
  const { mounted, press, pick, reacted } = await agentPanel()
  press("j")
  press("+")
  const picker = await mounted.frame()
  expect(picker).toContain("React on @opencode's message")
  expect(picker).toContain("Thumbs up")
  expect(picker).toContain("Eyes")

  const drawn = await pick("thumbs up")
  expect(mounted.actionMenu.submenu()).toBeNull()
  expect(reacted).toEqual([{ index: 1, content: "+1" }])
  expect((await loadAgentThreads(SOURCE))[0]!.messages[1]!.reactions).toEqual(["+1"])
  const pillLine = drawn.split("\n").find((line) => line.includes("👍"))
  expect(pillLine).toBeDefined()
  expect(drawn.indexOf("👍")).toBeGreaterThan(drawn.indexOf("Want me to push?"))
})

test("picking a reaction again takes it off, sending nothing more, and the picker says which are yours", async () => {
  const { mounted, press, pick, reacted } = await agentPanel()
  press("j")
  press("+")
  await pick("rocket")
  expect(reacted.map((r) => r.content)).toEqual(["rocket"])
  press("+")
  expect(await mounted.frame()).toContain("you reacted")
  const drawn = await pick("rocket")
  expect(reacted).toHaveLength(1)
  expect((await loadAgentThreads(SOURCE))[0]!.messages[1]!.reactions).toBeUndefined()
  expect(drawn).not.toContain("🚀")
})

test("a reaction on your own message is drawn under it and sent nowhere", async () => {
  const { mounted, press, pick, reacted } = await agentPanel()
  press("+")
  expect(await mounted.frame()).toContain("React on @you's message")
  const drawn = await pick("heart")
  expect(reacted).toEqual([])
  expect((await loadAgentThreads(SOURCE))[0]!.messages[0]!.reactions).toEqual(["heart"])
  expect(drawn.indexOf("❤")).toBeGreaterThan(drawn.indexOf("fix line three"))
  expect(drawn.indexOf("❤")).toBeLessThan(drawn.indexOf("Want me to push?"))
})
