import type { AppKeyContext } from "./key-context"
import type { EditKeysContext } from "../features/edits/keys"

/** What `]e`, `[e` and `X` need of the app (spec 122); null where nothing loads edits. */
export function editKeysContext(ctx: AppKeyContext): EditKeysContext | null {
  const { edits, deleteEdit } = ctx
  if (!edits || !deleteEdit) return null
  return {
    getVimState: ctx.getVimState,
    setVimState: ctx.setVimState,
    getLineMapping: ctx.getLineMapping,
    rebuildLineMapping: () => ctx.rebuildLineMapping(),
    ensureCursorVisible: () => ctx.ensureCursorVisible(),
    render: ctx.render,
    confirm: ctx.confirm,
    toast: ctx.toast,
    edits,
    deleteEdit,
    threadMotionContext: ctx.threadMotionContext,
  }
}
