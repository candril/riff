import { afterEach, expect, test } from "bun:test"
import { agentThread } from "../../testing/agent-threads"
import { startAgentSpinner } from "./spinner"
import { createAgentThreadsState } from "./state"
import type { AgentThreadState } from "./types"

const TICK = 5
let stop: (() => void) | null = null
afterEach(() => stop?.())

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Frames drawn over a few ticks, with no key pressed. */
async function framesWhile(setup: (state: ReturnType<typeof createAgentThreadsState>) => void): Promise<number> {
  const state = createAgentThreadsState()
  state.show()
  setup(state)
  let frames = 0
  stop = startAgentSpinner(state, () => frames++, TICK)
  await wait(TICK * 8)
  return frames
}

const asked = (state: AgentThreadState) =>
  agentThread("t1", { state, messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "why?" }] })

test.each(["queued", "working"] as const)("the spinner turns on its own while opencode is %s", async (pending) => {
  expect(await framesWhile((s) => s.set([asked(pending)]))).toBeGreaterThan(1)
})

test("the spinner turns on its own while riff is thinking, before its first word", async () => {
  expect(await framesWhile((s) => (s.set([asked("idle")]), s.setStreaming("t1", "")))).toBeGreaterThan(1)
})

test.each(["idle", "done", "failed"] as const)("nothing is drawn while the thread is %s", async (settled) => {
  expect(await framesWhile((s) => s.set([asked(settled)]))).toBe(0)
})

test("nothing is drawn while the panel is hidden, even with a thread queued", async () => {
  expect(await framesWhile((s) => (s.set([asked("queued")]), s.hide()))).toBe(0)
})

test("the ticks stop once the thread is no longer pending", async () => {
  const state = createAgentThreadsState()
  state.show()
  state.set([asked("queued")])
  let frames = 0
  stop = startAgentSpinner(state, () => frames++, TICK)
  await wait(TICK * 6)
  expect(frames).toBeGreaterThan(1)
  state.set([asked("done")])
  await wait(TICK * 2)
  const settled = frames
  await wait(TICK * 6)
  expect(frames).toBe(settled)
})
