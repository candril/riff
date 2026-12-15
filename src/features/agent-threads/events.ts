/**
 * What the opencode session reports about a thread, written into the
 * thread's files (spec 121): the state into thread.md's frontmatter, so
 * `riff threads` and every other riff window see it, and a result as an
 * opencode message with the one-line summary of what it touched.
 */

import type { OpencodeEvent, OpencodeTransport } from "../../providers/opencode/transport"
import { appendMessage, patchThread } from "../../storage/agent-threads"
import type { ThreadStore } from "./riff-answer"
import { DEFERRED_SUMMARY } from "./types"

const fileStore: ThreadStore = { appendMessage, patchThread }

export interface OpencodeEventsDeps {
  source: string
  store?: ThreadStore
  now?: () => Date
  saved?: (threadId: string) => void
  /** The session pushed; not tied to any thread. */
  pushed?: () => void
}

/** Follows `transport` until the returned stop is called. */
export function followOpencodeEvents(transport: Pick<OpencodeTransport, "on">, deps: OpencodeEventsDeps): () => void {
  const store = deps.store ?? fileStore
  const now = deps.now ?? (() => new Date())
  // A result and the done after it arrive together; each thread's writes keep their order.
  const queues = new Map<string, Promise<void>>()

  function write(threadId: string, run: () => Promise<unknown>) {
    const next = (queues.get(threadId) ?? Promise.resolve())
      .then(run)
      .catch(() => {})
      .then(() => deps.saved?.(threadId))
    queues.set(threadId, next)
    void next.then(() => {
      if (queues.get(threadId) === next) queues.delete(threadId)
    })
  }

  function apply(event: OpencodeEvent) {
    switch (event.kind) {
      case "working":
        // A summary left from waiting or an earlier run says nothing about this one.
        write(event.threadId, () => store.patchThread(deps.source, event.threadId, { state: "working", summary: null }))
        return
      case "deferred":
        write(event.threadId, async () => {
          if (event.text.trim()) {
            await store.appendMessage(deps.source, event.threadId, { author: "opencode", at: now().toISOString(), body: event.text.trim() })
          }
          await store.patchThread(deps.source, event.threadId, { state: "queued", summary: DEFERRED_SUMMARY })
        })
        return
      case "queued":
      case "done":
        write(event.threadId, () => store.patchThread(deps.source, event.threadId, { state: event.kind }))
        return
      case "failed":
        // The panel says why on opencode's row, until the next message.
        write(event.threadId, () => store.patchThread(deps.source, event.threadId, { state: "failed", summary: event.reason }))
        return
      case "result":
        write(event.threadId, async () => {
          await store.appendMessage(deps.source, event.threadId, {
            author: "opencode",
            at: now().toISOString(),
            body: event.text.trim() || "_(no reply)_",
          })
          await store.patchThread(deps.source, event.threadId, { summary: event.summary || null })
        })
        return
      case "pushed":
        deps.pushed?.()
        return
    }
  }

  return transport.on(apply)
}
