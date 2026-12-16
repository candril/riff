/**
 * The opencode session picker's state (spec 121): which session `/opencode`
 * goes to for the review key, asked on the first `/opencode` and from the
 * palette. A feature factory of its own, as ADR-003 has it.
 */

import { batch, createSignal } from "solid-js"
import type { SessionCandidate } from "../../providers/opencode/cardo"

/** A listed session, or a new one where the review is worked. */
export type SessionChoice = { kind: "session"; session: SessionCandidate } | { kind: "new" }

export interface SessionPickerRequest {
  title: string
  /** Where "New session" would start, as the row says it. */
  newLabel: string
  /** The session `/opencode` goes to now, marked in the list and selected; null with none linked. */
  currentId?: string | null
}

/** The lookup's answer: the sessions, best first, and where a new one would start if that changed. */
export interface SessionPickerFound {
  candidates: readonly SessionCandidate[]
  newLabel?: string
}

export interface SessionPickerSnapshot extends SessionPickerRequest {
  /** Null while the sessions are still being looked up. */
  candidates: readonly SessionCandidate[] | null
  selectedIndex: number
}

export type SessionPickerState = ReturnType<typeof createSessionPickerState>

export function createSessionPickerState() {
  const [request, setRequest] = createSignal<SessionPickerRequest | null>(null)
  const [candidates, setCandidates] = createSignal<readonly SessionCandidate[] | null>(null)
  const [selectedIndex, setSelectedIndex] = createSignal(0)
  let settle: ((choice: SessionChoice | null) => void) | null = null
  // A lookup still out for an earlier opening must not fill a later one.
  let generation = 0

  const rows = () => (candidates()?.length ?? 0) + 1

  function finish(choice: SessionChoice | null) {
    const resolve = settle
    settle = null
    generation++
    batch(() => {
      setRequest(null)
      setCandidates(null)
      setSelectedIndex(0)
    })
    resolve?.(choice)
  }

  return {
    open: () => request() !== null,
    snapshot(): SessionPickerSnapshot | null {
      const asked = request()
      return asked ? { ...asked, candidates: candidates(), selectedIndex: selectedIndex() } : null
    },
    /**
     * Opens the picker and settles with the reader's choice, or null on
     * Esc. The sessions arrive when `found` does, with where a new one
     * would start once that is known; until then only "New session" is
     * there to pick. A second ask settles the first as null.
     */
    ask(next: SessionPickerRequest, found: Promise<SessionPickerFound>): Promise<SessionChoice | null> {
      if (settle) finish(null)
      const asked = ++generation
      batch(() => {
        setRequest(next)
        setCandidates(null)
        setSelectedIndex(0)
      })
      void found.then(
        (result) => {
          if (asked !== generation) return
          batch(() => {
            setCandidates(result.candidates)
            if (result.newLabel) setRequest({ ...next, newLabel: result.newLabel })
            const current = next.currentId ? result.candidates.findIndex((c) => c.sessionID === next.currentId) : -1
            setSelectedIndex(Math.max(0, current))
          })
        },
        () => {
          if (asked === generation) setCandidates([])
        }
      )
      return new Promise((resolve) => {
        settle = resolve
      })
    },
    /** Wraps at either end, as the other pickers do. */
    move(delta: number) {
      const count = rows()
      setSelectedIndex((((selectedIndex() + delta) % count) + count) % count)
    },
    pick() {
      if (!request()) return
      const list = candidates() ?? []
      const session = list[selectedIndex()]
      finish(session ? { kind: "session", session } : { kind: "new" })
    },
    cancel() {
      if (request()) finish(null)
    },
  }
}
