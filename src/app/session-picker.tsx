import type { CliRenderer } from "@opentui/core"
import { Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { SessionPicker } from "../components/SessionPicker"
import type { SessionPickerModel } from "../components/session-picker-model"
import { mountSolid } from "./solid-island"

/**
 * The opencode session picker as a long-lived island. It has no field to
 * type into, so unlike the query pickers it is simply unmounted when closed.
 */
export function createSessionPickerIsland(renderer: CliRenderer) {
  const [state, setState] = createStore<{ model: SessionPickerModel | null }>({ model: null })
  const island = mountSolid(
    renderer,
    () => <Show when={state.model}>{(model: () => SessionPickerModel) => <SessionPicker model={model()} />}</Show>,
    // Above the agent panel and the palette it is opened from.
    { id: "session-picker-overlay", position: "absolute", top: 0, left: 0, width: "100%", height: "100%", zIndex: 100 }
  )
  return {
    host: island.host,
    update(next: SessionPickerModel | null) {
      setState("model", reconcile(next))
    },
    dispose: island.dispose,
  }
}

export type SessionPickerIsland = ReturnType<typeof createSessionPickerIsland>
