import { test, expect, describe } from "bun:test"
import { liveSessionFor, parseSessionFor, sessionFor, type RunCardo } from "./cardo"
import { createFakeTransport } from "./fake-transport"

const URL = "https://github.com/owner/repo/pull/1"
const answer = { sessionID: "ses_1", directory: "/work/repo", service: "http://127.0.0.1:4096" }

const answering =
  (stdout: string, exitCode = 0): RunCardo =>
  async () => ({ exitCode, stdout })

describe("sessionFor", () => {
  test("asks cardo for the PR's session as JSON", async () => {
    let asked: string[] = []
    const run: RunCardo = async (args) => {
      asked = args
      return { exitCode: 0, stdout: JSON.stringify(answer) }
    }
    expect(await sessionFor(URL, run)).toEqual(answer)
    expect(asked).toEqual(["session-for", URL, "--json"])
  })

  test("ignores fields it does not know", async () => {
    expect(await sessionFor(URL, answering(JSON.stringify({ ...answer, extra: 1 })))).toEqual(answer)
  })

  test("a missing binary is null", async () => {
    const run: RunCardo = async () => {
      throw Object.assign(new Error("Executable not found in $PATH: cardo"), { code: "ENOENT" })
    }
    expect(await sessionFor(URL, run)).toBeNull()
  })

  test("a non-zero exit is null, even with JSON on stdout", async () => {
    expect(await sessionFor(URL, answering(JSON.stringify(answer), 1))).toBeNull()
  })

  test("a hang is null after the timeout, and the run is aborted", async () => {
    let signal: AbortSignal | undefined
    const run: RunCardo = (_args, s) => {
      signal = s
      return new Promise(() => {})
    }
    expect(await sessionFor(URL, run, 20)).toBeNull()
    expect(signal?.aborted).toBe(true)
  })

  test("malformed JSON is null", async () => {
    expect(await sessionFor(URL, answering("not json"))).toBeNull()
    expect(await sessionFor(URL, answering(""))).toBeNull()
    expect(await sessionFor(URL, answering("null"))).toBeNull()
    expect(await sessionFor(URL, answering(JSON.stringify({ sessionID: "ses_1" })))).toBeNull()
    expect(await sessionFor(URL, answering(JSON.stringify({ ...answer, sessionID: "" })))).toBeNull()
  })
})

test("parseSessionFor reads cardo's answer", () => {
  expect(parseSessionFor(JSON.stringify(answer))).toEqual(answer)
  expect(parseSessionFor("[]")).toBeNull()
})

describe("liveSessionFor", () => {
  test("keeps cardo's answer when the session exists", async () => {
    expect(await liveSessionFor(URL, createFakeTransport(["ses_1"]), answering(JSON.stringify(answer)))).toEqual(
      answer
    )
  })

  test("drops it when the session is gone", async () => {
    expect(await liveSessionFor(URL, createFakeTransport([]), answering(JSON.stringify(answer)))).toBeNull()
  })

  test("drops it when asking fails", async () => {
    const transport = { exists: async () => Promise.reject(new Error("unreachable")) }
    expect(await liveSessionFor(URL, transport, answering(JSON.stringify(answer)))).toBeNull()
  })

  test("takes cardo's word without a transport", async () => {
    expect(await liveSessionFor(URL, null, answering(JSON.stringify(answer)))).toEqual(answer)
  })

  test("never asks the transport when cardo has no answer", async () => {
    let asked = false
    const transport = {
      exists: async () => {
        asked = true
        return true
      },
    }
    expect(await liveSessionFor(URL, transport, answering("", 1))).toBeNull()
    expect(asked).toBe(false)
  })
})
