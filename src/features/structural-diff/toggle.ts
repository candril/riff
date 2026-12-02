/**
 * `zd` (spec 120): the whole diff between difftastic's rows and git's. The
 * cursor stays on the line it was on, so the switch reads as the same place
 * drawn another way.
 */

import type { DiffLineMapping } from "../../vim-diff/line-mapping"
import type { VimCursorState } from "../../vim-diff/types"
import type { ToastState } from "../toast/state"
import { captureAnchor, relocate } from "../refresh/position"
import type { StructuralDiffState } from "./state"

export interface ToggleStructuralDeps {
  structural: Pick<StructuralDiffState, "toggle">
  getMapping: () => DiffLineMapping
  getVimState: () => VimCursorState
  setVimState: (state: VimCursorState) => void
  rebuildLineMapping: () => void
  toast: Pick<ToastState, "show" | "clear" | "current">
  render: () => void
}

const TOAST_MS = 2000

export function toggleStructuralDiff(deps: ToggleStructuralDeps): void {
  const anchor = captureAnchor(deps.getMapping(), deps.getVimState())
  const on = deps.structural.toggle()
  deps.rebuildLineMapping()
  if (anchor) deps.setVimState({ ...deps.getVimState(), line: relocate(deps.getMapping(), anchor).line })

  // Files difftastic cannot parse stay git's either way, so the toast says which diff was asked for.
  const message = on ? "Diff: difftastic (where it can parse the file)" : "Diff: git"
  deps.toast.show(message, "info")
  deps.render()
  setTimeout(() => {
    if (deps.toast.current()?.message !== message) return
    deps.toast.clear()
    deps.render()
  }, TOAST_MS)
}
