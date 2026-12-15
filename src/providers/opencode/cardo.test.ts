import { test, expect, describe } from "bun:test"
import { parseAllSessionsFor, parseSessionFor, sessionCandidatesFor, sessionFor, type RunCardo } from "./cardo"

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

const all = {
  candidates: [
    { ...answer, title: "Spec work", updated: 1700000000000, reasons: ["branch", "mentioned"] },
    { sessionID: "ses_2", directory: "/work/other", service: "http://127.0.0.1:4097", title: "Chat", updated: 1, reasons: ["mentioned"] },
  ],
  checkouts: ["/work/repo"],
}

describe("parseAllSessionsFor", () => {
  test("reads every candidate, best first, with its reasons and the checkouts", () => {
    expect(parseAllSessionsFor(JSON.stringify(all))).toEqual(all as never)
  })

  test("skips entries without a session and reasons it does not know", () => {
    const text = JSON.stringify({
      candidates: [{ sessionID: "" }, { ...answer, reasons: ["created", "psychic", 3] }],
      checkouts: ["/a", 4],
    })
    expect(parseAllSessionsFor(text)).toEqual({
      candidates: [{ ...answer, title: "", updated: 0, reasons: ["created"] }],
      checkouts: ["/a"],
    })
  })

  test("an answer without a candidates list is null", () => {
    expect(parseAllSessionsFor(JSON.stringify(answer))).toBeNull()
    expect(parseAllSessionsFor("not json")).toBeNull()
    expect(parseAllSessionsFor("null")).toBeNull()
  })

  test("empty lists stay empty", () => {
    expect(parseAllSessionsFor(JSON.stringify({ candidates: [], checkouts: [] }))).toEqual({ candidates: [], checkouts: [] })
  })
})

describe("sessionCandidatesFor", () => {
  test("asks cardo for every session with --all", async () => {
    const asked: string[][] = []
    const run: RunCardo = async (args) => {
      asked.push(args)
      return { exitCode: 0, stdout: JSON.stringify(all) }
    }
    expect((await sessionCandidatesFor(URL, run)).candidates.map((c) => c.sessionID)).toEqual(["ses_1", "ses_2"])
    expect(asked).toEqual([["session-for", URL, "--json", "--all"]])
  })

  test("a cardo without --all is asked again for its one pick", async () => {
    const asked: string[][] = []
    const run: RunCardo = async (args) => {
      asked.push(args)
      return args.includes("--all") ? { exitCode: 1, stdout: "" } : { exitCode: 0, stdout: JSON.stringify(answer) }
    }
    expect(await sessionCandidatesFor(URL, run)).toEqual({
      candidates: [{ ...answer, title: "", updated: 0, reasons: ["cardo"] }],
      checkouts: [],
    })
    expect(asked).toEqual([
      ["session-for", URL, "--json", "--all"],
      ["session-for", URL, "--json"],
    ])
  })

  test("a cardo that ignores --all and answers with one session falls back to it", async () => {
    expect((await sessionCandidatesFor(URL, answering(JSON.stringify(answer)))).candidates).toEqual([
      { ...answer, title: "", updated: 0, reasons: ["cardo"] },
    ])
  })

  test("the fallback without an answer is no candidates", async () => {
    expect(await sessionCandidatesFor(URL, answering("", 1))).toEqual({ candidates: [], checkouts: [] })
  })

  test("no cardo is no candidates, without a second try", async () => {
    let runs = 0
    const run: RunCardo = async () => {
      runs++
      throw new Error("Executable not found in $PATH: cardo")
    }
    expect(await sessionCandidatesFor(URL, run)).toEqual({ candidates: [], checkouts: [] })
    expect(runs).toBe(1)
  })

  test("a hang is no candidates after the timeout, and the run is aborted", async () => {
    let signal: AbortSignal | undefined
    const run: RunCardo = (_args, s) => {
      signal = s
      return new Promise(() => {})
    }
    expect(await sessionCandidatesFor(URL, run, 20)).toEqual({ candidates: [], checkouts: [] })
    expect(signal?.aborted).toBe(true)
  })
})
