/**
 * Sync preview keys: Esc closes, Enter sends what has focus (comments or
 * edits), Tab moves focus between the two. The preview owns the keyboard
 * while it is up, and it has no field to type into.
 */

import type { RiffKeymap } from "../../app/keymap"
import { anyModifiers } from "../../app/key-variants"
import type { SyncPreviewState } from "./state"

export interface SyncPreviewKeyDeps {
  syncPreview: Pick<SyncPreviewState, "open" | "loading" | "close" | "focus" | "applying" | "setFocus">
  render: () => void
  onExecuteSync: () => void
  /** Applies the pending edits (spec 122); without it Enter only syncs. */
  onApplyEdits?: () => void
  /** Whether there are both comments and edits, so Tab has somewhere to go. */
  bothSections?: () => boolean
}

export function registerSyncPreviewKeys(riffKeymap: RiffKeymap, deps: SyncPreviewKeyDeps): () => void {
  const captured = riffKeymap.capture(() => deps.syncPreview.open())
  const busy = () => deps.syncPreview.loading() || deps.syncPreview.applying()
  const unregisterLayer = riffKeymap.keymap.registerLayer({
    enabled: () => captured.holds(),
    commands: [
      {
        name: "syncPreview.close",
        title: "Close the sync preview",
        category: "Sync preview",
        palette: false,
        run: () => {
          deps.syncPreview.close()
          deps.render()
        },
      },
      {
        name: "syncPreview.sync",
        title: "Sync",
        category: "Sync preview",
        palette: false,
        run: () => {
          if (busy()) return
          if (deps.syncPreview.focus() === "edits" && deps.onApplyEdits) deps.onApplyEdits()
          else deps.onExecuteSync()
        },
      },
      {
        name: "syncPreview.switchSection",
        title: "Comments or edits",
        category: "Sync preview",
        palette: false,
        run: () => {
          if (busy() || !deps.bothSections?.()) return
          deps.syncPreview.setFocus(deps.syncPreview.focus() === "edits" ? "comments" : "edits")
          deps.render()
        },
      },
    ],
    bindings: [
      ...anyModifiers("escape", "syncPreview.close"),
      ...anyModifiers("return", "syncPreview.sync"),
      // The parser calls the key "return", but the keymap matches an event
      // named "enter" as a different key, though both name Enter.
      ...anyModifiers("enter", "syncPreview.sync"),
      { key: "tab", cmd: "syncPreview.switchSection" },
    ],
  })
  return () => {
    captured()
    unregisterLayer()
  }
}
