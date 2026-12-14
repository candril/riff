/**
 * Who answers a message written in an agent thread (spec 121). riff's
 * agent does, unless the message invites the PR's opencode session by
 * name and riff knows that session. "@opencode push" is a message like any
 * other: the session decides what it asks for.
 */

export type AgentRoute = { to: "riff" } | { to: "opencode" }

/** `@opencode` as a word of its own: not inside an address, nor the start of a longer name. */
const INVITE = /(?:^|[^\w@.])@opencode(?![\w-])/i

export function invitesOpencode(text: string): boolean {
  return INVITE.test(text)
}

/**
 * `linked` is whether a session is linked to the PR. Without one an
 * invitation goes to riff's agent: it cannot be delivered, and an
 * unanswered thread is worse than one riff's agent answers.
 */
export function routeMessage(text: string, linked: boolean): AgentRoute {
  return linked && invitesOpencode(text) ? { to: "opencode" } : { to: "riff" }
}
