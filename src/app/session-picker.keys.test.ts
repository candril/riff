import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { escape, keysOn } from "../testing/chat-keys"
import { fakeAgent } from "../features/chat/fake-agent"
import type { CardoSession, SessionCandidate } from "../providers/opencode/cardo"
import { createFakeTransport, type FakeTransport } from "../providers/opencode/fake-transport"
import { loadOpencodeLink } from "../storage/opencode-link"
import { createAgentDispatch } from "./agent-dispatch"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`
const SOURCE = "gh:owner/repo#7"
const SERVICE = "http://127.0.0.1:4096"
const candidate = (sessionID: string, directory: string, reasons: SessionCandidate["reasons"], title: string): SessionCandidate => ({
  sessionID,
  directory,
  service: SERVICE,
  title,
  updated: 0,
  reasons,
})
const MENTIONED = candidate("ses_main", "/src/repo", ["mentioned"], "Talked about it")
const ON_BRANCH = candidate("ses_ws", "/src/agents/feat-greet", ["branch"], "Works on it")

async function until(arrived: () => boolean) {
  for (let i = 0; i < 400 && !arrived(); i++) await new Promise((resolve) => setTimeout(resolve, 1))
  expect(arrived()).toBe(true)
}

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-session-picker-keys-"))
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

/** riff on a PR with no session chosen, the picker wired as app.ts wires it. */
async function onPr() {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set([])
  const riff = fakeAgent()
  const transports: FakeTransport[] = []
  const render = () => {
    if (!mounted.setup.renderer.isDestroyed) mounted.render()
  }
  const agentDispatch = createAgentDispatch({
    demo: false,
    agent: () => riff.agent,
    agentThreads: mounted.agentThreads,
    source: () => SOURCE,
    files: () => mounted.ctx.getState().files,
    reload: () => {},
    render,
    afterPush: () => {},
    link: {
      connect: async (session: CardoSession) => {
        const transport = createFakeTransport([session.sessionID])
        transports.push(transport)
        return transport
      },
    },
    start: {
      pr: () => ({ owner: "owner", repo: "repo", number: 7, url: "https://github.com/owner/repo/pull/7", title: "Greets", headRef: "feat/greet", fork: null }),
      pick: (request, found) => {
        const chosen = mounted.sessionPicker.ask(request, found)
        void found.then(render, render)
        render()
        return chosen
      },
      candidates: {
        cardo: async () => ({ candidates: [MENTIONED, ON_BRANCH], checkouts: [] }),
        info: async (sessionID) => [MENTIONED, ON_BRANCH].find((c) => c.sessionID === sessionID) ?? null,
        inDirectory: async () => [],
      },
      toast: () => {},
    },
  })
  keysOn(mounted, { getCommentScope: mounted.ctx.split.commentScope, agentDispatch: agentDispatch.dispatch, render })
  await mounted.frame()
  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  mounted.setup.mockInput.pressKey("n")
  await mounted.frame()
  await mounted.setup.mockInput.typeText("/oc fix the greeting")
  mounted.setup.mockInput.pressEnter()
  await until(() => mounted.sessionPicker.snapshot()?.candidates?.length === 2)
  return { mounted, riff, transports, agentDispatch }
}

test("the first /oc on a PR shows the picker over the app; j and Enter pick a session, which gets the message and is kept", async () => {
  const { mounted, riff, transports, agentDispatch } = await onPr()
  const drawn = await mounted.frame()
  expect(drawn).toContain("opencode session for #7")
  expect(drawn).toMatch(/Talked about it\s+mentioned the PR/)
  expect(drawn).toMatch(/Works on it\s+on the PR's branch/)
  expect(drawn).toContain("New session")

  mounted.setup.mockInput.pressKey("j")
  await mounted.frame()
  expect(mounted.sessionPicker.snapshot()!.selectedIndex).toBe(1)
  mounted.setup.mockInput.pressEnter()
  await until(() => transports.length === 1 && transports[0]!.sent.length === 1)
  expect(mounted.sessionPicker.open()).toBe(false)
  expect(mounted.agentThreads.linkedSession()).toBe("ses_ws")
  expect(transports[0]!.sent[0]!.prompt).toEndWith("\nyou: fix the greeting")
  expect(riff.asked).toHaveLength(0)
  expect(await loadOpencodeLink(SOURCE)).toMatchObject({ sessionID: "ses_ws" })
  expect(await mounted.frame()).not.toContain("opencode session for #7")
  agentDispatch.close()
})

test("Esc in the picker hands the message to riff's agent and chooses nothing", async () => {
  const { mounted, riff, transports, agentDispatch } = await onPr()
  await escape(mounted)
  await until(() => riff.asked.length === 1)
  expect(mounted.sessionPicker.open()).toBe(false)
  expect(transports).toHaveLength(0)
  expect(await loadOpencodeLink(SOURCE)).toBeNull()
  agentDispatch.close()
})
