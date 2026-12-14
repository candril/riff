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
    // No session: riff's agent answers rather than nobody.
    ["/opencode fix this", false, "riff"],
    ["/oc fix this", false, "riff"],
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
})

describe("withoutCommand", () => {
  test.each([
    ["/opencode fix this", "fix this"],
    ["/oc  fix this", "fix this"],
    ["/opencode\nfix\nthis", "fix\nthis"],
    ["/opencode", ""],
    ["fix /opencode this", "fix /opencode this"],
  ])("%j → %j", (text, sent) => {
    expect(withoutCommand(text)).toBe(sent)
  })
})
