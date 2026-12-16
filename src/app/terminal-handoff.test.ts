import { describe, expect, test } from "bun:test"
import { terminalHandoff } from "./terminal-handoff"

/** A renderer that refuses to resume while its suspend is pending, as OpenTUI 0.6's does. */
function fakeRenderer() {
  const calls: string[] = []
  let pending: Promise<void> | null = null
  let finish = () => {}
  return {
    calls,
    finishSuspend: () => finish(),
    renderer: {
      suspend() {
        calls.push("suspend")
        pending = new Promise<void>((resolve) => {
          finish = () => {
            pending = null
            resolve()
          }
        })
        return pending
      },
      resume() {
        if (pending) throw new Error("Native scene resume requires completed suspension")
        calls.push("resume")
      },
    },
  }
}

describe("terminalHandoff", () => {
  test("a resume asked for while the suspend is pending waits for it, then draws", async () => {
    const fake = fakeRenderer()
    const draws: string[] = []
    const terminal = terminalHandoff(fake.renderer, () => draws.push("render"))
    void terminal.suspend()
    // An editor that could not start: riff resumes in the same tick.
    const resumed = terminal.resume()
    fake.finishSuspend()
    await resumed
    expect(fake.calls).toEqual(["suspend", "resume"])
    expect(draws).toEqual(["render"])
  })

  test("a renderer that throws on resume does not reject: no caller awaits it", async () => {
    const terminal = terminalHandoff({ suspend: () => undefined, resume: () => { throw new Error("no") } })
    await terminal.suspend()
    await expect(terminal.resume()).resolves.toBeUndefined()
  })
})
