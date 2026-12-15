import { test, expect, afterEach } from "bun:test"
import { BoxRenderable } from "@opentui/core"
import { createTestRenderer, type TestRendererSetup } from "@opentui/core/testing"
import { createSessionPickerIsland } from "./session-picker"
import { sessionPickerModel } from "../components/session-picker-model"
import type { SessionPickerSnapshot } from "../features/agent-threads/session-picker-state"
import { trimFrame } from "../testing/frame"

let setup: TestRendererSetup | null = null

afterEach(() => {
  setup?.renderer.destroy()
  setup = null
})

async function screen() {
  await setup!.renderOnce()
  await setup!.renderOnce()
  return trimFrame(setup!.captureCharFrame())
}

const NOW = Date.UTC(2026, 0, 1, 12)

const snapshot = (over: Partial<SessionPickerSnapshot> = {}): SessionPickerSnapshot => ({
  title: "opencode session for #12",
  newLabel: "/work/repo-pr-12",
  candidates: [
    {
      sessionID: "ses_work",
      directory: "/work/repo-spec",
      service: "http://127.0.0.1:4096",
      title: "Spec work",
      updated: NOW - 3 * 60_000,
      reasons: ["branch"],
    },
  ],
  selectedIndex: 0,
  ...over,
})

test("the session picker draws its sessions and New session, follows the selection and closes", async () => {
  setup = await createTestRenderer({ width: 120, height: 24 })
  const island = createSessionPickerIsland(setup.renderer)
  const parent = new BoxRenderable(setup.renderer, { width: "100%", height: "100%" })
  setup.renderer.root.add(parent)
  parent.add(island.host)
  expect(await screen()).toBe("")

  island.update(sessionPickerModel(snapshot({ candidates: null }), 24, NOW, "/home"))
  let frame = await screen()
  expect(frame).toContain("opencode session for #12")
  expect(frame).toContain("Looking for sessions…")
  expect(frame).toMatch(/New session\s+\/work\/repo-pr-12/)

  island.update(sessionPickerModel(snapshot(), 24, NOW, "/home"))
  frame = await screen()
  expect(frame).toMatch(/Spec work\s+on the PR's branch\s+\/work\/repo-spec\s+3m/)
  expect(frame).toContain("/opencode goes to the session you pick, from now on")
  expect(frame.indexOf("Spec work")).toBeLessThan(frame.indexOf("New session"))
  expect(frame).toContain("esc riff's agent")

  island.update(null)
  expect(await screen()).toBe("")
  island.dispose()
})
