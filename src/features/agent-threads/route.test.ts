import { describe, expect, test } from "bun:test"
import { routeMessage, withoutCommand } from "./route"

describe("routeMessage", () => {
  test.each([
    ["why is this a Map?", true, "riff"],
    ["why is this a Map?", false, "riff"],
    ["/opencode fix this", true, "opencode"],
    ["/oc fix this", true, "opencode"],
    ["/OpenCode fix this", true, "opencode"],
    ["/opencode", true, "opencode"],
    ["  /oc\nfix this", true, "opencode"],
    ["/opencode push", true, "opencode"],
    ["fix this /oc", true, "opencode"],
    ["fix this /opencode", true, "opencode"],
    ["fix this\n/OC  \n", true, "opencode"],
    // No session: riff's agent answers rather than nobody.
    ["/opencode fix this", false, "riff"],
    ["/oc fix this", false, "riff"],
    ["fix this /oc", false, "riff"],
    ["fix /oc this", true, "riff"],
    ["fix foo/oc", true, "riff"],
    ["fix this /ocr", true, "riff"],
    ["could you fix this, /opencode?", true, "riff"],
    ["first line\n/opencode take it from here", true, "riff"],
    ["@opencode fix this", true, "riff"],
    ["/opencoder fix this", true, "riff"],
    ["/ocr fix this", true, "riff"],
    ["/fix", true, "riff"],
    ["push", true, "riff"],
  ] as const)("%j with a session linked: %p → %s", (text, linked, to) => {
    expect(routeMessage(text, linked)).toEqual({ to })
  })

  test.each([
    ["/opencode fix this", "choose-opencode"],
    ["fix this /oc", "choose-opencode"],
    ["why is this a Map?", "riff"],
  ] as const)("%j with no session but one riff can start → %s", (text, to) => {
    expect(routeMessage(text, false, true)).toEqual({ to })
  })

  test("a linked session wins over starting one", () => {
    expect(routeMessage("/oc fix", true, true)).toEqual({ to: "opencode" })
  })
})

describe("withoutCommand", () => {
  test.each([
    ["/opencode fix this", "fix this"],
    ["/oc  fix this", "fix this"],
    ["/opencode\nfix\nthis", "fix\nthis"],
    ["/opencode", ""],
    ["fix /opencode this", "fix /opencode this"],
    ["fix this /oc", "fix this"],
    ["fix\nthis /opencode  \n", "fix\nthis"],
    ["fix foo/oc", "fix foo/oc"],
  ])("%j → %j", (text, sent) => {
    expect(withoutCommand(text)).toBe(sent)
  })
})
