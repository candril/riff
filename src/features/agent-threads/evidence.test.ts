import { describe, expect, test } from "bun:test"
import { opencodeAnswered, outlivedByReply } from "./evidence"

describe("opencodeAnswered", () => {
  const you = (body: string, at = "2026-12-16T10:00:00.000Z") => ({ author: "you", body, at })
  const opencode = { author: "opencode", body: "Done.", at: "2026-12-16T10:01:00.000Z" }
  const riff = { author: "riff", body: "Because.", at: "2026-12-16T10:02:00.000Z" }

  test.each([
    ["a reply after the ask", [you("/oc fix"), opencode], true],
    ["two replies, as riff threads reply and the transport both posted", [you("/oc fix"), opencode, opencode], true],
    ["no reply yet", [you("/oc fix")], false],
    ["asked again after the reply", [you("/oc fix"), opencode, you("/oc and this")], false],
    // A question to riff after opencode's answer asks opencode nothing.
    ["riff asked after opencode answered", [you("/oc fix"), opencode, you("why?"), riff], true],
    ["no /oc anywhere: the reviewer's last message", [you("fix"), opencode], true],
    ["no /oc anywhere, asked after", [opencode, you("fix")], false],
    ["no messages", [], false],
  ])("%s", (_, messages, answered) => {
    expect(opencodeAnswered(messages)).toBe(answered)
  })
})

describe("outlivedByReply", () => {
  const ask = { author: "you", body: "/oc fix", at: "2026-12-16T10:00:00.000Z" }
  const reply = { author: "opencode", body: "Queued behind aa92bdc2.", at: "2026-12-16T10:01:00.000Z" }

  test("a queued or working stored before the reply is over", () => {
    expect(outlivedByReply({ state: "queued", stateAt: "2026-12-16T10:00:01.000Z", messages: [ask, reply] })).toBe(true)
    expect(outlivedByReply({ state: "working", stateAt: "2026-12-16T10:00:30.000Z", messages: [ask, reply] })).toBe(true)
  })

  test("one stored with no time, as before riff kept it, is older than any reply", () => {
    expect(outlivedByReply({ state: "queued", messages: [ask, reply] })).toBe(true)
  })

  test("one stored after the reply stands: a subagent took the thread up again", () => {
    expect(outlivedByReply({ state: "working", stateAt: "2026-12-16T10:02:00.000Z", messages: [ask, reply] })).toBe(false)
  })

  test("no reply since the ask, or a state that claims nothing, stands", () => {
    expect(outlivedByReply({ state: "queued", messages: [ask] })).toBe(false)
    expect(outlivedByReply({ state: "queued", messages: [reply, { ...ask, at: "2026-12-16T10:02:00.000Z" }] })).toBe(false)
    expect(outlivedByReply({ state: "failed", messages: [ask, reply] })).toBe(false)
    expect(outlivedByReply({ state: "done", messages: [ask, reply] })).toBe(false)
  })
})
