import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { prInfo } from "../testing/pr-info"
import { EDIT_DIFF, handEdit, pendingEdit } from "../testing/edits"
import { loadEdits, writeEdit } from "../storage/edits"
import { loadAgentThreads, type StoredAgentThread } from "../storage/agent-threads"
import type { AgentThreadDispatch } from "../features/agent-threads/compose"
import type { Edit } from "../features/edits/types"
import { clearReviewKeys, setReviewKey } from "../storage/review-key"

/*
 * Spec 122, Handed to opencode, through the real keymap: `v` in the sync
 * preview's Edits section and `gv` in a local review each start one /oc
 * thread and leave the edits marked with it.
 */

const SOURCE = "gh:owner/repo#7"
// A local review is keyed by its bookmark, as review-key-resolve keys one.
const LOCAL = "local"

const roots: string[] = []
let home: string | undefined
let app: Awaited<ReturnType<typeof mountApp>> | null = null
beforeEach(async () => {
  home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-edits-handoff-keys-"))
  roots.push(root)
  process.env.HOME = root
  setReviewKey(LOCAL, { owner: "owner", repo: "repo", name: "feat/x" })
})
afterEach(async () => {
  await app?.dispose()
  app = null
  process.env.HOME = home
  clearReviewKeys()
})
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(1)
  if (!done()) throw new Error(`never: ${what}`)
}

async function mounted(source: string, stored: Edit[], state: object) {
  for (const edit of stored) await writeEdit(source, edit)
  const m = await mountApp(EDIT_DIFF, { width: 120, height: 20, head: "head1", loadEdits: () => loadEdits(source) })
  app = m
  m.show({ source, focusedPanel: "diff", ...state })
  m.agentThreads.setLinkedSession("ses_1")
  const asked: StoredAgentThread[] = []
  const dispatch: AgentThreadDispatch = {
    toRiff() {
      throw new Error("riff's agent must not answer")
    },
    toOpencode: (thread) => void asked.push(thread),
  }
  const keys = keysOn(m, { agentDispatch: dispatch })
  return { m, keys, asked, press: (key: string) => m.setup.mockInput.pressKey(key) }
}

test("v in the sync preview's Edits section hands every pending edit to opencode in one thread, the edits kept and marked", async () => {
  const A = pendingEdit("a", "src/a.ts", 3, ["const c = 4"], ["const c = 40"])
  const { m, asked, press } = await mounted(SOURCE, [A], { appMode: "pr", prInfo: prInfo("", { number: 7 }) })
  m.syncPreview.show("edits")
  m.render()
  press("v")
  await until(() => m.edits.list()[0]?.opencode !== undefined, "the edit is marked")

  expect(m.syncPreview.open()).toBe(false)
  expect(asked).toHaveLength(1)
  const thread = asked[0]!
  expect(thread.messages[0]!.body).toStartWith("/oc make this work (my edits are a hint); ask here if unclear, push when green.\n\n```diff")
  expect(thread.messages[0]!.body).toContain("+const c = 40")
  expect(thread.anchor).toMatchObject({ filename: "src/a.ts", line: 3 })
  expect(await loadAgentThreads(SOURCE)).toHaveLength(1)
  expect((await loadEdits(SOURCE)).map((e) => e.opencode)).toEqual([{ thread: thread.id }])
  expect(m.toast.current()?.message).toBe("1 edit with opencode")

  m.render()
  const frame = (await m.frame()).split("\n")
  expect(frame[0]).toContain("✎ 1 · 1 with opencode")
  expect(frame.some((row) => row.startsWith("✎") && row.includes("const c = 40"))).toBe(true)

  // Opened again, the edit is listed as with opencode; v has nothing left to hand over.
  m.syncPreview.show("edits")
  m.render()
  expect(await m.frame()).toContain("✎ with opencode")
  press("v")
  await until(() => m.toast.current()?.message === "No pending edit to hand to opencode", "nothing left")
  expect(asked).toHaveLength(1)
})

test("gv in a local review hands the hand edits to opencode as a hint, nothing to commit", async () => {
  const H = handEdit("h", "src/a.ts", 3, ["const c = 3"], ["const c = 4"])
  const { m, asked, press } = await mounted(LOCAL, [H], { appMode: "local" })
  m.render()
  press("g")
  press("v")
  await until(() => m.edits.list()[0]?.opencode !== undefined, "the hand edit is marked")

  expect(asked).toHaveLength(1)
  const body = asked[0]!.messages[0]!.body
  expect(body).toStartWith("/oc make this work (my edits are a hint); ask here if unclear, don't commit.\n\n```diff")
  expect(m.edits.counts()).toMatchObject({ hand: 0, withOpencode: 1 })
  m.render()
  expect((await m.frame()).split("\n")[0]).toContain("✎ 1 · 1 with opencode")
})

test("gv on a PR does nothing", async () => {
  const A = pendingEdit("a", "src/a.ts", 3, ["const c = 4"], ["const c = 40"])
  const { m, asked, press } = await mounted(SOURCE, [A], { appMode: "pr", prInfo: prInfo("", { number: 7 }) })
  press("g")
  press("v")
  await Bun.sleep(5)
  expect(asked).toEqual([])
  expect(m.edits.list()[0]!.opencode).toBeUndefined()
})
