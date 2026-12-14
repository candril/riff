import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { agentThread } from "../testing/agent-threads"
import { restoreAgentOpenOnly } from "../features/agent-threads/panel-filters"
import { loadPanelFilters, updatePanelFilters, type PanelFilters } from "../storage/caches"

const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,10 @@
${Array.from({ length: 10 }, (_, i) => `+export const line${i + 1} = ${i + 1}`).join("\n")}
`

const SOURCE = "gh:owner/repo#7"
const at = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const })
const THREADS = [
  agentThread("a1", { anchor: at(2), messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "why two apples" }] }),
  agentThread("a2", { anchor: at(4), messages: [{ author: "you", at: "2026-12-14T11:01:00Z", body: "why four pears" }] }),
  agentThread("a3", { anchor: at(6), resolved: true, messages: [{ author: "you", at: "2026-12-14T11:02:00Z", body: "settled six" }] }),
]

// H is saved into the repo's `.riff`: a throwaway repo takes it rather than the working copy the tests run from.
const cwd = process.cwd()
let root = ""
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "riff-agent-filter-"))
  await mkdir(join(root, ".git"), { recursive: true })
  process.chdir(root)
})
afterAll(async () => {
  process.chdir(cwd)
  await rm(root, { recursive: true, force: true })
})

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

const PROMPT = "/filter threads…"

/** The agent panel open and focused on THREADS, H saved as app.ts saves it, each write kept to be awaited. */
async function agentPanelApp() {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: SOURCE, selectedFileIndex: 0 })
  mounted.agentThreads.set(THREADS)
  const writes: Promise<void>[] = []
  keysOn(mounted, {
    getCommentScope: mounted.ctx.split.commentScope,
    savePanelFilters: (source: string, patch: Partial<PanelFilters>) => {
      const write = updatePanelFilters(source, patch)
      writes.push(write)
      return write
    },
  })
  await mounted.frame()
  mounted.setup.mockInput.pressKey("r", { ctrl: true })
  await mounted.frame()
  expect(mounted.agentThreads.open()).toBe(true)
  expect(mounted.ctx.getState().focusedPanel).toBe("agent-threads")
  return { mounted, writes }
}

test("/ and typing narrow the agent threads, the prompt in the panel; Enter keeps the filter and Esc drops it", async () => {
  const { mounted } = await agentPanelApp()
  const unfiltered = await mounted.frame()
  expect(unfiltered).toContain("why two apples")
  expect(unfiltered).not.toContain(PROMPT)

  mounted.setup.mockInput.pressKey("/")
  expect(await mounted.frame()).toContain(PROMPT)
  // j and k type into the field rather than walk the threads.
  await mounted.setup.mockInput.typeText("pears")
  const narrowed = await mounted.frame()
  expect(mounted.agentThreads.filter()).toBe("pears")
  expect(narrowed).toContain("why four pears")
  expect(narrowed).not.toContain("why two apples")
  expect(mounted.agentThreads.highlightedIndex()).toBe(0)

  mounted.setup.mockInput.pressEnter()
  const kept = await mounted.frame()
  expect(mounted.agentThreads.filterInput()).toBe(false)
  expect(kept).toContain("/pears")
  expect(kept).not.toContain("why two apples")
  // The panel's keys are back: / opens the prompt again.
  mounted.setup.mockInput.pressKey("/")
  await mounted.frame()
  expect(mounted.agentThreads.filterInput()).toBe(true)

  mounted.setup.mockInput.pressEscape()
  // A lone Esc is only told apart from the start of a sequence once the parser's wait is over.
  await Bun.sleep(50)
  const dropped = await mounted.frame()
  expect({ filter: mounted.agentThreads.filter(), filterInput: mounted.agentThreads.filterInput() }).toEqual({ filter: "", filterInput: false })
  expect(dropped).toContain("why two apples")
  expect(dropped).not.toContain("/pears")
  // Still open: Esc dropped the filter, not the panel.
  expect(mounted.agentThreads.open()).toBe(true)
})

test("the filter matches a thread's file as well as its messages, and keys walk only what it left", async () => {
  const { mounted } = await agentPanelApp()
  mounted.setup.mockInput.pressKey("/")
  await mounted.setup.mockInput.typeText("greet.ts")
  mounted.setup.mockInput.pressEnter()
  await mounted.frame()
  expect(mounted.agentThreads.filter()).toBe("greet.ts")
  mounted.setup.mockInput.pressKey("/")
  await mounted.setup.mockInput.typeText("x")
  mounted.setup.mockInput.pressEnter()
  const none = await mounted.frame()
  expect(mounted.agentThreads.filter()).toBe("greet.tsx")
  expect(none).not.toContain("why two apples")
  mounted.setup.mockInput.pressKey("j")
  expect(mounted.agentThreads.highlightedIndex()).toBe(0)
})

test("H is kept with the PR: after a reload the panel opens on the open threads alone, and H again is kept too", async () => {
  const first = await agentPanelApp()
  first.mounted.setup.mockInput.pressKey("H")
  await Promise.all(first.writes)
  expect(first.mounted.agentThreads.openOnly()).toBe(true)
  expect((await loadPanelFilters(SOURCE)).agentOpenThreadsOnly).toBe(true)
  // The human panel's own H is untouched.
  expect((await loadPanelFilters(SOURCE)).openThreadsOnly).toBe(false)
  await first.mounted.dispose()
  app = null

  const second = await agentPanelApp()
  expect(second.mounted.agentThreads.openOnly()).toBe(false)
  // What app.ts does as a PR loads (followAgentThreads).
  await restoreAgentOpenOnly(second.mounted.agentThreads, SOURCE, () => second.mounted.ctx.getState().source)
  const reloaded = await second.mounted.frame()
  expect(second.mounted.agentThreads.openOnly()).toBe(true)
  expect(reloaded).toContain("why two apples")
  expect(reloaded).not.toContain("settled six")

  second.mounted.setup.mockInput.pressKey("H")
  await Promise.all(second.writes)
  expect((await loadPanelFilters(SOURCE)).agentOpenThreadsOnly).toBe(false)
})

test("a restore that settles after a switch to another review leaves that review's H alone", async () => {
  const { mounted } = await agentPanelApp()
  await updatePanelFilters(SOURCE, { agentOpenThreadsOnly: true })
  await restoreAgentOpenOnly(mounted.agentThreads, SOURCE, () => "gh:owner/repo#8")
  expect(mounted.agentThreads.openOnly()).toBe(false)
})
