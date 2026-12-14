import type { BoxRenderable, CliRenderer, Renderable } from "@opentui/core"
import { batch, createSignal } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { ThreadPanelView } from "../components/ThreadPanelView"
import { threadPanelMarkdown } from "../components/thread-panel-markdown"
import { PANEL_PADDING_X } from "../components/thread-rows-estimate"
import { threadPanelModel, type ThreadPanelInput, type ThreadPanelModel } from "../components/thread-panel-model"
import { colors, theme } from "../theme"
import { withBodiesAsDrawn } from "./thread-panel"
import { mountSolid } from "./solid-island"
import { createIslandComposer } from "./island-composer"
import { createIslandPrompt } from "./island-prompt"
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

/** The highlighted entry's key, and where the window it is in starts. */
function focusOf(model: ThreadPanelModel): { key: string | null; window: string } {
  const window = `${model.window.before}:${model.threads[0]?.key ?? ""}`
  for (const thread of model.threads) {
    if (thread.row?.highlighted) return { key: thread.key, window }
    const comment = thread.comments.find((c) => c.highlighted)
    if (comment) return { key: comment.key, window }
  }
  return { key: null, window }
}

/**
 * The agent threads (spec 121) in the thread column, in the human panel's
 * place: the same view, drawn from the same model with the agent's
 * statuses. It has a composer of its own, so writing in an agent thread
 * never touches the comment composer's draft, and a `/` filter field of its
 * own, as each island owns its prompt's field.
 * `onActivity` hears every change to the composer's text and cursor, for
 * the `/opencode` completion.
 *
 * Within the window of threads the model picks, the stack scrolls by rows:
 * an agent's answer is often taller than the panel, and the window, whole
 * threads at a time, would leave its tail under the fold. The offset is
 * settled while painting, when the rows' real heights are known: each
 * time the highlight moves it is brought fully into view or, where it is
 * taller than the viewport, the edge it was reached by is, and `scrollBy`
 * walks the rest of it a row at a time.
 */
export function createAgentThreadPanelIsland(renderer: CliRenderer, options: { onActivity?: ComposerActivity } = {}) {
  const [state, setState] = createStore({ model: empty() })
  const [scrolled, setScrolled] = createSignal(false)
  const markdown = threadPanelMarkdown(renderer)
  const composer = createIslandComposer()
  const prompt = createIslandPrompt("agent-filter")
  let viewport: BoxRenderable | undefined
  let offset = 0
  let reveal = false
  let focus = focusOf(empty())
  let highlightedIndex = 0
  let cameUp = false

  /** The viewport's rows between its edge rows, which carry the hints. */
  const viewportRows = () => Math.max(1, (viewport?.height ?? 2) - 2)

  function stackOf(): Renderable | undefined {
    const stack = viewport?.getChildren()[0]
    return viewport && !viewport.isDestroyed ? stack : undefined
  }

  /** Where the highlighted entry is laid out in the stack, unscrolled; as `ThreadPanelIsland.layout` walks it. */
  function highlightedRows(stack: Renderable): { top: number; bottom: number } | null {
    const children = stack.getChildren()
    let at = 0
    for (const thread of state.model.threads) {
      if (thread.file) at++
      if (thread.row) {
        const row = children[at++]
        if (row && thread.key === focus.key) return { top: row.y - stack.y + thread.row.gap, bottom: row.y - stack.y + row.height }
      }
      for (const comment of thread.comments) {
        const row = children[at++]
        if (row && comment.key === focus.key) return { top: row.y - stack.y + comment.gap, bottom: row.y - stack.y + row.height }
      }
    }
    return null
  }

  function settle(stack: Renderable, next: number): void {
    offset = Math.max(0, Math.min(next, stack.height - viewportRows()))
    stack.translateY = -offset
    const shown = offset > 0
    // Not from inside the paint: the hint it shows is a node of its own.
    if (shown !== scrolled()) queueMicrotask(() => setScrolled(shown))
  }

  function revealHighlighted(this: Renderable): void {
    const stack = stackOf()
    if (!stack) return
    if (!reveal) return settle(stack, offset)
    reveal = false
    const entry = highlightedRows(stack)
    if (!entry) return settle(stack, offset)
    const rows = viewportRows()
    // One taller than the viewport shows the edge the highlight came in by, so j and k walk on through it.
    const next =
      entry.bottom - entry.top > rows
        ? cameUp ? entry.bottom - rows : entry.top
        : entry.top < offset ? entry.top : entry.bottom > offset + rows ? entry.bottom - rows : offset
    settle(stack, next)
  }

  const island = mountSolid(
    renderer,
    () => {
      const field = prompt.createField()
      const composerField = composer.createField()
      return (
        <ThreadPanelView
          model={state.model}
          field={field}
          composer={composerField}
          markdown={markdown}
          scrolled={scrolled()}
          viewportRef={(ref) => {
            viewport = ref
            ref.renderBefore = revealHighlighted
          }}
        />
      )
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
        const next = focusOf(model)
        // A new window starts at its first thread's top, which is the stack's.
        if (next.window !== focus.window) offset = 0
        if (next.key !== focus.key || next.window !== focus.window) {
          reveal = true
          cameUp = input.highlightedIndex < highlightedIndex
        }
        focus = next
        highlightedIndex = input.highlightedIndex
      }
      island.host.visible = input !== null
    },
    /**
     * Scroll the stack a row toward `delta` while the highlighted entry
     * still runs past that edge of the viewport; false once it is in view
     * that way, when j and k move the highlight instead.
     */
    scrollBy(delta: 1 | -1): boolean {
      const stack = stackOf()
      const entry = stack && highlightedRows(stack)
      if (!stack || !entry) return false
      const past = delta > 0 ? entry.bottom > offset + viewportRows() : entry.top < offset
      if (!past) return false
      settle(stack, offset + delta)
      return true
    },
    /** `/`'s field, handed its session as the human panel's is (prompt-routing.ts). */
    prompt: prompt.prompt,
    field: prompt.field,
    /** The composer's textarea, which the panel's keys read and fill. */
    composer: composer.handle,
    dispose() {
      island.dispose()
    },
  }
}

export type AgentThreadPanelIsland = ReturnType<typeof createAgentThreadPanelIsland>
