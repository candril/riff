import type { AgentThreadsState } from "./state"

/** A tenth of a second: the spinner's frame length in `statusChip`. */
export const SPINNER_TICK_MS = 100

/**
 * Redraws every frame while the panel shows a pending row, so its spinner turns without a key;
 * nothing is drawn while the panel is hidden or nothing is pending. Returns the stop.
 */
export function startAgentSpinner(
  agentThreads: Pick<AgentThreadsState, "open" | "pending">,
  render: () => void,
  every: number = SPINNER_TICK_MS
): () => void {
  const timer = setInterval(() => {
    if (agentThreads.open() && agentThreads.pending()) render()
  }, every)
  return () => clearInterval(timer)
}
