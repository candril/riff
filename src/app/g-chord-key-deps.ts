import type { KeyEvent } from "@opentui/core"
import type { AppKeyContext } from "./key-context"
import type { GChordDeps } from "./g-chord-commands"
import type { GChordKeyDeps } from "./g-chord-keys"
import type { BlameKeys } from "../features/blame/keys"
import { followLinkContext } from "./follow-link-deps"
import { appKeyTakes } from "./app-keys"
import { blameKeysContext } from "./blame-key-deps"
import { createBlameColumnKeys } from "../features/blame/column-keys"
import { runAbsorbHandEdits } from "../features/edits/absorb"
import { handOffHandEdits } from "../features/edits/handoff"

/**
 * What the `g` chords need of the app. `blame` is the object createAppKeys
 * shares with the blame peek's layer, so a single one owns every request.
 */
export function gChordDeps(ctx: AppKeyContext, blame: BlameKeys): GChordDeps {
  return {
    getState: ctx.getState,
    setState: ctx.setState,
    render: ctx.render,
    help: ctx.help,
    commentsPicker: ctx.commentsPicker,
    executeAction: ctx.executeAction,
    reviewPreviewOpenContext: ctx.reviewPreviewOpenContext,
    syncPreviewOpenContext: ctx.syncPreviewOpenContext,
    prInfoPanelOpenContext: ctx.prInfoPanelOpenContext,
    externalToolsContext: ctx.externalToolsContext,
    foldsContext: ctx.foldsContext,
    refreshContext: ctx.refreshContext,
    followLinkContext: followLinkContext(ctx),
    blame,
    blameColumn: createBlameColumnKeys(blameKeysContext(ctx)),
    linePeek: ctx.linePeek,
    blamePeek: ctx.blamePeek,
    vimHandler: ctx.vimHandler,
    renderedMarkdown: {
      getState: ctx.getState,
      getMapping: ctx.getLineMapping,
      getVimState: ctx.getVimState,
      setVimState: ctx.setVimState,
      rendered: ctx.renderedMarkdown,
      fileContent: ctx.fileContent,
      loadFileContent: ctx.loadFileContent,
      rebuildLineMapping: ctx.rebuildLineMapping,
      cursorView: ctx.cursorView,
      toast: ctx.toast,
      render: ctx.render,
    },
    absorbHandEdits: () => {
      const edits = ctx.edits
      if (!edits) return
      void runAbsorbHandEdits({ getState: ctx.getState, edits, toast: ctx.toast, refresh: ctx.refreshContext.handleRefresh, render: ctx.render })
    },
    handOffHandEdits: () =>
      void handOffHandEdits({
        getState: ctx.getState,
        agentThreads: ctx.agentThreads,
        agentDispatch: ctx.agentDispatch,
        edits: ctx.edits,
        toast: ctx.toast,
        render: ctx.render,
      }),
    nestedDiff: {
      getState: ctx.getState,
      getMapping: ctx.getLineMapping,
      getVimState: ctx.getVimState,
      setVimState: ctx.setVimState,
      nested: ctx.nestedDiff,
      rebuildLineMapping: ctx.rebuildLineMapping,
      cursorView: ctx.cursorView,
      toast: ctx.toast,
      render: ctx.render,
    },
  }
}

/**
 * What the g layer needs beyond gChordDeps: the keys its pending `g` must
 * not swallow. They come from outside because they are other layers' keys,
 * the chat's reach (askedFirst) and the app layer's (ignoresChords).
 */
export function gChordKeyDeps(ctx: AppKeyContext, blame: BlameKeys, askedFirst: (key: KeyEvent) => boolean): GChordKeyDeps {
  return { ...gChordDeps(ctx, blame), askedFirst, ignoresChords: appKeyTakes }
}
