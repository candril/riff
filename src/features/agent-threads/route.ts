/**
 * Who answers a message written in an agent thread (spec 121). riff's
 * agent does, unless the message starts or ends with `/opencode` (or
 * `/oc`): then the session chosen for the review key does, or, while none
 * is, the one the reader picks (or starts) then. "/opencode push" is a
 * message like any other: the session decides what it asks for.
 */

export type AgentRoute = { to: "riff" } | { to: "opencode" } | { to: "choose-opencode" }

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
 * `linked` is whether a session is linked to the review, `choosable`
 * whether riff can ask which one to use. With neither the command goes to riff's
 * agent as typed: it cannot be delivered, and an unanswered thread is
 * worse than one riff's agent answers.
 */
export function routeMessage(text: string, linked: boolean, choosable = false): AgentRoute {
  if (!invitesOpencode(text)) return { to: "riff" }
  if (linked) return { to: "opencode" }
  return choosable ? { to: "choose-opencode" } : { to: "riff" }
}
