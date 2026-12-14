/**
 * The agent panel's H, remembered with the review in its panels file as the
 * human panel's is, so a PR opens with the panel narrowed as it was left.
 * The `/` filter is not kept: the human panel's is not either.
 */

import { loadPanelFilters, updatePanelFilters, type PanelFilters } from "../../storage/caches"
import type { AgentThreadsState } from "./state"

export type SaveAgentOpenOnly = (source: string, patch: Partial<PanelFilters>) => Promise<void>

export function saveAgentOpenOnly(source: string, on: boolean, save: SaveAgentOpenOnly = updatePanelFilters): void {
  void save(source, { agentOpenThreadsOnly: on }).catch(() => {})
}

/**
 * Puts H back as the review's file has it. `current` is the review on screen
 * once the read settles: a switch in the meantime leaves the next review's
 * own setting alone.
 */
export async function restoreAgentOpenOnly(
  agentThreads: Pick<AgentThreadsState, "setOpenOnly">,
  source: string,
  current: () => string,
  load: (source: string) => Promise<PanelFilters> = loadPanelFilters
): Promise<void> {
  const filters = await load(source)
  if (current() === source) agentThreads.setOpenOnly(filters.agentOpenThreadsOnly)
}
