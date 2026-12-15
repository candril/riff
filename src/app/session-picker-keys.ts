import type { SessionPickerState } from "../features/agent-threads/session-picker-state"
import type { RiffKeymap } from "./keymap"
import { anyModifiers } from "./key-variants"

export interface SessionPickerKeyDeps {
  sessionPicker: Pick<SessionPickerState, "open" | "move" | "pick" | "cancel">
  render: () => void
}

/**
 * The session picker holds every key while it is up, as the confirmation
 * dialog does: a message waits on its answer. It has no query, so j and k
 * move as well as the arrows and Ctrl-n/Ctrl-p.
 */
export function registerSessionPickerKeys(riffKeymap: RiffKeymap, deps: SessionPickerKeyDeps): () => void {
  const captured = riffKeymap.capture(() => deps.sessionPicker.open())
  const command = (name: string, title: string, run: () => void) => ({
    name: `sessionPicker.${name}`,
    title,
    category: "Session picker",
    palette: false,
    run: () => {
      run()
      deps.render()
    },
  })
  const unregisterLayer = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds(),
    commands: [
      command("pick", "Use the selected session", () => deps.sessionPicker.pick()),
      command("cancel", "Hand the message to riff's agent", () => deps.sessionPicker.cancel()),
      command("up", "Select the previous session", () => deps.sessionPicker.move(-1)),
      command("down", "Select the next session", () => deps.sessionPicker.move(1)),
    ],
    bindings: [
      ...anyModifiers("return", "sessionPicker.pick"),
      ...anyModifiers("enter", "sessionPicker.pick"),
      ...anyModifiers("escape", "sessionPicker.cancel"),
      ...anyModifiers("q", "sessionPicker.cancel"),
      ...anyModifiers("up", "sessionPicker.up"),
      ...anyModifiers("k", "sessionPicker.up"),
      ...anyModifiers("ctrl+p", "sessionPicker.up"),
      ...anyModifiers("down", "sessionPicker.down"),
      ...anyModifiers("j", "sessionPicker.down"),
      ...anyModifiers("ctrl+n", "sessionPicker.down"),
    ],
  })
  return () => {
    captured()
    unregisterLayer()
  }
}
