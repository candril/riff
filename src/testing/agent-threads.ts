import { threadPanelModel, type ThreadPanelInput } from "../components/thread-panel-model"
import { agentThreadStatuses, agentThreadsAsComments, type AgentPanelView } from "../features/agent-threads/adapter"
import type { AgentThread } from "../features/agent-threads/types"

export const AGENT_NOW = Date.parse("2026-12-14T12:00:00Z")

/** An agent thread on line 3 of src/greet.ts with one question, idle unless `fields` say otherwise. */
export function agentThread(id: string, fields: Partial<AgentThread> = {}): AgentThread {
  return {
    id,
    anchor: { filename: "src/greet.ts", line: 3, side: "RIGHT" },
    resolved: false,
    state: "idle",
    summary: null,
    messages: [{ author: "you", at: "2026-12-14T11:55:00Z", body: `why ${id}?` }],
    ...fields,
  }
}

/** What the agent panel is handed for `threads`, as the frame pass builds it, at AGENT_NOW. */
export function agentPanelInput(
  threads: AgentThread[],
  input: Partial<ThreadPanelInput> = {},
  view: AgentPanelView = {}
): ThreadPanelInput & { now: number } {
  return {
    comments: agentThreadsAsComments(threads, view.streaming),
    scopeFilename: null,
    composeFilename: "",
    line: 0,
    replyTarget: null,
    viewer: null,
    note: false,
    mode: "view",
    appMode: "pr",
    highlightedIndex: 0,
    editingId: null,
    draft: "",
    focused: true,
    expanded: false,
    width: 60,
    viewportRows: 0,
    pickerRoom: null,
    mentionPicker: null,
    emojiPicker: null,
    symbolPicker: null,
    symbolCandidates: [],
    mentionCandidates: [],
    mentionSearchQuery: null,
    expandedThreadIds: view.toggledThreads ?? new Set(),
    openShelves: view.openShelves ?? new Set(),
    unseenIds: new Set(),
    filter: "",
    filterInput: false,
    openOnly: null,
    flashLabels: new Map(),
    agent: { statuses: agentThreadStatuses(threads, view.streaming) },
    now: AGENT_NOW,
    ...input,
  }
}

export const agentModel = (threads: AgentThread[], input: Partial<ThreadPanelInput> = {}, view: AgentPanelView = {}) =>
  threadPanelModel(agentPanelInput(threads, input, view))
