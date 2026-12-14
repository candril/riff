import { describe, expect, test } from "bun:test"
import { SPINNER_FRAMES, statusChip, textOf } from "../../components/thread-panel-model"
import { theme } from "../../theme"
import { agentModel, agentThread } from "../../testing/agent-threads"

import { AGENT_NOW as NOW } from "../../testing/agent-threads"

/** Every note and folded-row chip the model gives a thread, as text. */
function statusTextOf(model: ReturnType<typeof agentModel>, key: string): string {
  const thread = model.threads.find((t) => t.key === key || t.comments[0]?.key === key)!
  return thread.row ? textOf(thread.row.status ?? []) : textOf(thread.comments[0]!.notes)
}

describe("statusChip", () => {
  test("each state has its sign and colour; idle has no chip", () => {
    expect(statusChip({ state: "queued", summary: null }, NOW)).toEqual([{ text: "◷ queued", fg: theme.yellow }])
    expect(statusChip({ state: "done", summary: null }, NOW)[0]!.text).toBe("✓ done")
    expect(statusChip({ state: "failed", summary: null }, NOW)).toEqual([{ text: "✗ failed", fg: theme.red }])
    expect(statusChip({ state: "working", summary: null }, NOW)[0]!.fg).toBe(theme.sapphire)
    expect(statusChip({ state: "idle", summary: null }, NOW)).toEqual([])
  })

  test("the summary follows the state", () => {
    expect(textOf(statusChip({ state: "done", summary: "edited 3 files" }, NOW))).toBe("✓ done · edited 3 files")
  })

  test("the spinner turns one frame per tenth of a second of the pass's clock", () => {
    const at = (now: number) => statusChip({ state: "working", summary: null }, now)[0]!.text
    expect(at(0)).toBe(`${SPINNER_FRAMES[0]} working`)
    expect(at(100)).toBe(`${SPINNER_FRAMES[1]} working`)
    expect(at(SPINNER_FRAMES.length * 100)).toBe(`${SPINNER_FRAMES[0]} working`)
  })
})

describe("the agent panel's model", () => {
  test("says the thread's state and summary on its root, and never ◌ local", () => {
    const model = agentModel([agentThread("t1", { state: "done", summary: "edited 3 files" })])
    const text = statusTextOf(model, "t1")
    expect(text).toContain("✓ done · edited 3 files")
    expect(JSON.stringify(model)).not.toContain("◌ local")
  })

  test("a PR-level thread is listed first, under a PR header", () => {
    const model = agentModel([
      agentThread("on-line", { messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "line" }] }),
      agentThread("on-pr", { anchor: null, messages: [{ author: "you", at: "2026-12-14T11:59:00Z", body: "pr" }] }),
    ])
    const first = model.threads[0]!
    expect(first.key === "on-pr" || first.comments[0]?.key === "on-pr").toBe(true)
    expect(first.file?.name).toBe("PR")
  })

  test("names itself and says when there is nothing", () => {
    const model = agentModel([])
    expect(model.header.label).toBe("agent threads")
    expect(model.emptyText).toBe("No agent threads yet.")
  })
})
