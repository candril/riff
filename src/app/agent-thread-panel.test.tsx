import { afterEach, expect, test } from "bun:test"
import { SPINNER_FRAMES } from "../components/thread-panel-model"
import { mountRenderable } from "../testing/frame"
import { AGENT_NOW, agentPanelInput, agentThread } from "../testing/agent-threads"
import { createAgentThreadPanelIsland, type AgentThreadPanelIsland } from "./agent-thread-panel"

let mounted: Awaited<ReturnType<typeof mountRenderable>> | null = null
let island: AgentThreadPanelIsland | null = null
afterEach(async () => {
  island?.dispose()
  await mounted?.dispose()
  mounted = island = null
})

async function panel() {
  mounted = await mountRenderable(
    (renderer) => {
      island = createAgentThreadPanelIsland(renderer)
      return island.host
    },
    { width: 70, height: 24 }
  )
  return { island: island!, frame: mounted.frame }
}

const at = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const })

test("each thread says where its subagent is: queued, working with the spinner, done with what it did, failed", async () => {
  const { island, frame } = await panel()
  island.update(
    agentPanelInput(
      [
        agentThread("q", { anchor: at(1), state: "queued" }),
        agentThread("w", { anchor: at(2), state: "working" }),
        agentThread("d", { anchor: at(3), state: "done", summary: "edited 3 files" }),
        agentThread("f", { anchor: at(4), state: "failed" }),
      ],
      { width: 70 }
    )
  )
  const drawn = await frame()
  expect(drawn).toContain("agent threads")
  expect(drawn).toContain("◷ queued")
  expect(drawn).toContain(`${SPINNER_FRAMES[Math.floor(AGENT_NOW / 100) % SPINNER_FRAMES.length]} working`)
  expect(drawn).toContain("✓ done · edited 3 files")
  expect(drawn).toContain("✗ failed")
  expect(drawn).not.toContain("◌ local")
})

test("null hides the panel, and with no threads it says so", async () => {
  const { island, frame } = await panel()
  island.update(agentPanelInput([], { width: 70 }))
  expect(await frame()).toContain("No agent threads yet.")
  island.update(null)
  expect(island.host.visible).toBe(false)
})
