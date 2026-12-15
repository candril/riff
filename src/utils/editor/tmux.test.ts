import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { openInTmuxWindowUntilClosed, type TmuxRunner } from "./tmux"

function fakeTmux(opts: { newWindow?: { code: number; stderr: string } } = {}) {
  const calls: string[][] = []
  const waiters = new Map<string, () => void>()
  const runner: TmuxRunner = {
    channel: () => "ch-1",
    run: (args) => {
      calls.push(args)
      if (args[0] === "wait-for" && args[1] === "-S") {
        waiters.get(args[2]!)?.()
        return Promise.resolve({ code: 0, stderr: "" })
      }
      if (args[0] === "wait-for") return new Promise((resolve) => waiters.set(args[1]!, () => resolve({ code: 0, stderr: "" })))
      return Promise.resolve(opts.newWindow ?? { code: 0, stderr: "" })
    },
  }
  return { runner, calls, signal: (channel: string) => waiters.get(channel)?.() }
}

describe("openInTmuxWindowUntilClosed", () => {
  let editor: string | undefined
  beforeEach(() => {
    editor = process.env.EDITOR
    process.env.EDITOR = "nvim"
  })
  afterEach(() => {
    if (editor === undefined) delete process.env.EDITOR
    else process.env.EDITOR = editor
  })

  test("waits on a channel the window's shell signals when it exits, killed or not", async () => {
    const tmux = fakeTmux()
    const opened = await openInTmuxWindowUntilClosed("/ws/src/a b.ts", 4, { cwd: "/ws" }, tmux.runner)
    expect(tmux.calls).toEqual([
      ["wait-for", "ch-1"],
      [
        "new-window", "-c", "/ws", "sh", "-c",
        `trap 'tmux wait-for -S '\\''ch-1'\\''' EXIT; trap 'exit 129' HUP TERM INT; 'nvim' '+4' '/ws/src/a b.ts'`,
      ],
    ])
    if (!opened.ok) throw new Error(opened.error)
    let closed = false
    void opened.closed.then(() => (closed = true))
    await Promise.resolve()
    expect(closed).toBe(false)
    tmux.signal("ch-1")
    await opened.closed
    expect(closed).toBe(true)
  })

  test("a window that does not open releases its own waiter and says why", async () => {
    const tmux = fakeTmux({ newWindow: { code: 1, stderr: "no server running" } })
    expect(await openInTmuxWindowUntilClosed("/f.ts", undefined, {}, tmux.runner)).toEqual({ ok: false, error: "no server running" })
    expect(tmux.calls.at(-1)).toEqual(["wait-for", "-S", "ch-1"])
  })
})
