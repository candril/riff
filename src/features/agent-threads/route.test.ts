import { describe, expect, test } from "bun:test"
import { routeMessage } from "./route"

describe("routeMessage", () => {
  test.each([
    ["why is this a Map?", true, "riff"],
    ["why is this a Map?", false, "riff"],
    ["@opencode fix this", true, "opencode"],
    ["could you fix this, @opencode?", true, "opencode"],
    ["first line\n@opencode take it from here", true, "opencode"],
    ["@OpenCode fix this", true, "opencode"],
    ["@opencode push", true, "opencode"],
    // No session: riff's agent answers rather than nobody.
    ["@opencode fix this", false, "riff"],
    ["mail me at me@opencode.ai", true, "riff"],
    ["@opencode-bot fix this", true, "riff"],
    ["@opencoder fix this", true, "riff"],
    ["opencode should fix this", true, "riff"],
    ["/fix", true, "riff"],
    ["push", true, "riff"],
  ] as const)("%j with a session linked: %p → %s", (text, linked, to) => {
    expect(routeMessage(text, linked)).toEqual({ to })
  })
})
