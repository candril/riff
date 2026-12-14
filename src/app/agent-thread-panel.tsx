import type { CliRenderer } from "@opentui/core"
import { batch } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { ThreadPanelView } from "../components/ThreadPanelView"
import { threadPanelMarkdown } from "../components/thread-panel-markdown"
import { PANEL_PADDING_X } from "../components/thread-rows-estimate"
import { threadPanelModel, type ThreadPanelInput, type ThreadPanelModel } from "../components/thread-panel-model"
import { colors, theme } from "../theme"
import { withBodiesAsDrawn } from "./thread-panel"
import { mountSolid } from "./solid-island"
import { createIslandComposer } from "./island-composer"
import type { ComposerActivity } from "./composer-session"
import type { AgentThreadPanelInput } from "./panel-frame-models"

const empty = (): ThreadPanelModel => ({
  header: { label: "", filterText: null, filterInput: false, note: null, noteFg: colors.secondary, right: null, labelFg: colors.textMuted, rightFg: theme.overlay0 },
  window: { before: 0, after: 0 },
  threads: [],
  threadSizes: [],
  empty: true,
  emptyText: "",
  composer: null,
  picker: null,
  hints: null,
})

/**
 * The agent threads (spec 121) in the thread column, in the human panel's
 * place: the same view, drawn from the same model with the agent's
 * statuses. It has a composer of its own, so writing in an agent thread
 * never touches the comment composer's draft, and no filter field yet.
 * `onActivity` hears every change to the composer's text and cursor, for
 * the `@opencode` completion.
 */
export function createAgentThreadPanelIsland(renderer: CliRenderer, options: { onActivity?: ComposerActivity } = {}) {
  const [state, setState] = createStore({ model: empty() })
  const markdown = threadPanelMarkdown(renderer)
  const composer = createIslandComposer()

  const island = mountSolid(
    renderer,
    () => {
      const composerField = composer.createField()
      return <ThreadPanelView model={state.model} field={<box />} composer={composerField} markdown={markdown} viewportRef={() => {}} />
    },
    {
      id: "agent-thread-panel",
      flexShrink: 1,
      height: "100%",
      flexDirection: "column",
      backgroundColor: theme.mantle,
      paddingX: PANEL_PADDING_X,
      overflow: "hidden",
      visible: false,
    }
  )

  return {
    host: island.host,
    update(input: AgentThreadPanelInput | (ThreadPanelInput & { now: number }) | null) {
      const session = input && "composer" in input ? input.composer : null
      composer.compose(session && { ...session, onActivity: options.onActivity })
      if (input) {
        island.host.width = input.width
        // As the human panel's: a fixed width turns shrinking off, and the panel must give way to the tree.
        island.host.flexShrink = 1
        const model = withBodiesAsDrawn(threadPanelModel(input))
        batch(() => setState("model", reconcile(model, { key: "key" })))
      }
      island.host.visible = input !== null
    },
    /** The composer's textarea, which the panel's keys read and fill. */
    composer: composer.handle,
    dispose() {
      island.dispose()
    },
  }
}

export type AgentThreadPanelIsland = ReturnType<typeof createAgentThreadPanelIsland>
