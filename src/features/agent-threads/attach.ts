/**
 * The agent composer's `@` (spec 121): the chat's attachments (spec 102),
 * which the chat column lost to the PR-level thread on a PR, beside
 * `@opencode`, which routes the message rather than attaching anything.
 */

import type { AppState } from "../../state"
import type { AtPicker } from "../../components/at-picker"
import { chatAtCandidates, type AtCandidate } from "../chat/at-candidates"
import { attachPickerView } from "../chat/at-picker"
import type { MentionPickerState } from "../inline-comment-overlay/composer-pickers-state"

const OPENCODE: AtCandidate = { text: "@opencode", keys: ["opencode"] }

/** `@opencode` first, and only with a linked session to deliver it to; then what the chat offers. */
export function agentAtCandidates(state: AppState, linked: boolean): AtCandidate[] {
  return [...(linked ? [OPENCODE] : []), ...chatAtCandidates(state)]
}

/** The list the composer draws while an `@` is typed, or null while none is. */
export function agentAtPicker(state: AppState, linked: boolean, session: MentionPickerState | null): AtPicker | null {
  return session ? attachPickerView(agentAtCandidates(state, linked), session) : null
}
