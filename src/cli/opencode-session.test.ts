import { afterEach, expect, test } from "bun:test"
import type { CardoSession } from "../providers/opencode/cardo"
import { setCheckoutStore } from "../storage/pr-store"
import { linkSessionFromFlag, type SessionFlagDeps } from "./opencode-session"

afterEach(() => setCheckoutStore("local", null))

function deps(found: CardoSession | null, save?: SessionFlagDeps["save"]) {
  const saved: Array<[string, CardoSession]> = []
  return {
    saved,
    deps: {
      lookup: async () => found,
      fallbackService: () => "http://127.0.0.1:4096",
      save: save ?? (async (source: string, session: CardoSession) => void saved.push([source, session])),
    } satisfies SessionFlagDeps,
  }
}

test("a session a server has is stored with its own directory and server", async () => {
  const { saved, deps: d } = deps({ sessionID: "ses_1", directory: "/work/pr", service: "http://127.0.0.1:5000" })
  expect(await linkSessionFromFlag("gh:o/r#7", "ses_1", "/cwd", d)).toBeNull()
  expect(saved).toEqual([["gh:o/r#7", { sessionID: "ses_1", directory: "/work/pr", service: "http://127.0.0.1:5000" }]])
})

test("a session no server answers for yet is stored all the same, in the working directory on service.json's server", async () => {
  const { saved, deps: d } = deps(null)
  expect(await linkSessionFromFlag("gh:o/r#7", "ses_1", "/cwd", d)).toBeNull()
  expect(saved).toEqual([["gh:o/r#7", { sessionID: "ses_1", directory: "/cwd", service: "http://127.0.0.1:4096" }]])
})

test("a review with no store, or a save that fails, says why", async () => {
  const { saved, deps: d } = deps(null)
  expect(await linkSessionFromFlag("local", "ses_1", "/cwd", d)).toBe("this review has no store to keep an opencode session in")
  expect(saved).toEqual([])

  setCheckoutStore("local", "/repo/.riff/local")
  const failing = deps(null, async () => {
    throw new Error("read-only file system")
  })
  expect(await linkSessionFromFlag("local", "ses_1", "/cwd", failing.deps)).toBe("read-only file system")
})
