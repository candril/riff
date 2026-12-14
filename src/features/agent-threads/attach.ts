/**
 * The agent composer's `@` (spec 121): `@opencode`, which routes the
 * message rather than attaching anything, and the change's other files as
 * `@path`. The chat's `@line`, `@selection`, `@file` and `@pr` (spec 102)
 * are not offered: a thread is sent with its anchor, or the PR, already.
 */

import type { AppState } from "../../state"
import type { AtPicker } from "../../components/at-picker"
import { fileAtCandidates, type AtCandidate } from "../chat/at-candidates"
import { attachPickerView } from "../chat/at-picker"
import type { MentionPickerState } from "../inline-comment-overlay/composer-pickers-state"

const OPENCODE: AtCandidate = { text: "@opencode", keys: ["opencode"] }

/** `@opencode` first, and only with a linked session to deliver it to; then the change's files. */
export function agentAtCandidates(state: AppState, linked: boolean): AtCandidate[] {
  return [...(linked ? [OPENCODE] : []), ...fileAtCandidates(state)]
}

/** The list the composer draws while an `@` is typed, or null while none is. */
export function agentAtPicker(state: AppState, linked: boolean, session: MentionPickerState | null): AtPicker | null {
  return session ? attachPickerView(agentAtCandidates(state, linked), session) : null
}
