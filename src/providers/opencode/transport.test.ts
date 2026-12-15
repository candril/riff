import { describe, expect, test } from "bun:test"
import { isPushCommand, offersPush, resultSummary, titleNamesThread } from "./transport"

describe("titleNamesThread", () => {
  test("finds the id standing on its own", () => {
    expect(titleNamesThread("riff thread a1b2: fix", "a1b2")).toBe(true)
    expect(titleNamesThread("[a1b2]", "a1b2")).toBe(true)
    expect(titleNamesThread("a1b2", "a1b2")).toBe(true)
  })

  test("not inside a longer id", () => {
    expect(titleNamesThread("thread a1b23", "a1b2")).toBe(false)
    expect(titleNamesThread("xa1b2", "a1b2")).toBe(false)
    expect(titleNamesThread("a1b2-3 then a1b2", "a1b2")).toBe(true)
    expect(titleNamesThread("anything", "")).toBe(false)
  })

  const uuid = "5836ca3b-d5ab-4a06-a9b6-0d71edea6ae2"

  test("a uuid by its first eight characters or more, as the lead titles its subagents", () => {
    expect(titleNamesThread("riff 5836ca3b", uuid)).toBe(true)
    expect(titleNamesThread("riff thread 5836ca3b-d5ab: drop the comment", uuid)).toBe(true)
    expect(titleNamesThread(`riff thread ${uuid}`, uuid)).toBe(true)
  })

  test("not by a shorter prefix, another id's, or one glued to more", () => {
    expect(titleNamesThread("riff 5836ca3", uuid)).toBe(false)
    expect(titleNamesThread("riff 5836ca3c", uuid)).toBe(false)
    expect(titleNamesThread("riff x5836ca3b", uuid)).toBe(false)
    expect(titleNamesThread("riff 5836ca3b0", uuid)).toBe(false)
  })
})

describe("resultSummary", () => {
  test("names the edits and a push", () => {
    expect(resultSummary(0, false)).toBe("no edits")
    expect(resultSummary(1, false)).toBe("edited 1 file")
    expect(resultSummary(3, false)).toBe("edited 3 files")
    expect(resultSummary(2, true)).toBe("edited 2 files, pushed")
  })
})

describe("offersPush", () => {
  test("only after edits, when the text mentions pushing and nothing was pushed", () => {
    expect(offersPush("Shall I push?", 1, false)).toBe(true)
    expect(offersPush("Shall I push?", 0, false)).toBe(false)
    expect(offersPush("Pushed.", 1, true)).toBe(false)
    expect(offersPush("Fixed it.", 2, false)).toBe(false)
  })
})

describe("isPushCommand", () => {
  test("git push and jj git push, not a dry run or a lookalike", () => {
    expect(isPushCommand("git push origin main")).toBe(true)
    expect(isPushCommand("jj git push -b fix")).toBe(true)
    expect(isPushCommand("cd /r && jj  git push")).toBe(true)
    expect(isPushCommand("git push --dry-run")).toBe(false)
    expect(isPushCommand("git pushd")).toBe(false)
    expect(isPushCommand("echo 'mygit push'")).toBe(false)
  })
})
