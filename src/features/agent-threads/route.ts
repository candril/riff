/**
 * Who answers a message written in an agent thread (spec 121). riff's
 * agent does, unless the message starts or ends with `/opencode` (or
 * `/oc`): then the PR's session does, or, while none is linked, one riff
 * offers to start. "/opencode push" is a message like any other: the
 * session decides what it asks for.
 */

export type AgentRoute = { to: "riff" } | { to: "opencode" } | { to: "start-opencode" }

/** The names the composer offers after a leading `/`, the full one first. */
export const OPENCODE_COMMANDS = ["/opencode", "/oc"] as const

/**
 * The command as the message's first or last word: `/opencoder`, `foo/oc`
 * or a `/oc` in the middle is text.
 */
const LEADING = /^\s*\/(?:opencode|oc)(?=\s|$)/i
const TRAILING = /(?:^|\s)\/(?:opencode|oc)\s*$/i

export function invitesOpencode(text: string): boolean {
  return LEADING.test(text) || TRAILING.test(text)
}

/** What opencode is told: the message without its command. */
export function withoutCommand(text: string): string {
  if (LEADING.test(text)) return text.replace(LEADING, "").trim()
  return text.replace(TRAILING, "").trim()
}

/**
 * `linked` is whether a session is linked to the PR, `startable` whether
 * riff can offer to start one. With neither the command goes to riff's
 * agent as typed: it cannot be delivered, and an unanswered thread is
 * worse than one riff's agent answers.
 */
export function routeMessage(text: string, linked: boolean, startable = false): AgentRoute {
  if (!invitesOpencode(text)) return { to: "riff" }
  if (linked) return { to: "opencode" }
  return startable ? { to: "start-opencode" } : { to: "riff" }
}
