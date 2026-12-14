/**
 * Who answers a message written in an agent thread (spec 121). riff's
 * agent does, unless the message starts with `/opencode` (or `/oc`) and
 * riff knows the PR's session. "/opencode push" is a message like any
 * other: the session decides what it asks for.
 */

export type AgentRoute = { to: "riff" } | { to: "opencode" }

/** The names the composer offers after a leading `/`, the full one first. */
export const OPENCODE_COMMANDS = ["/opencode", "/oc"] as const

/** The command as the message's first word: `/opencoder` or a `/oc` further in is text. */
const COMMAND = /^\s*\/(?:opencode|oc)(?=\s|$)/i

export function invitesOpencode(text: string): boolean {
  return COMMAND.test(text)
}

/** What opencode is told: the message without its command. */
export function withoutCommand(text: string): string {
  return text.replace(COMMAND, "").trim()
}

/**
 * `linked` is whether a session is linked to the PR. Without one the
 * command goes to riff's agent as typed: it cannot be delivered, and an
 * unanswered thread is worse than one riff's agent answers.
 */
export function routeMessage(text: string, linked: boolean): AgentRoute {
  return linked && invitesOpencode(text) ? { to: "opencode" } : { to: "riff" }
}
