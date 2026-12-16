import type { AppKeyContext } from "./key-context"
import { createOpenLink } from "./open-link"
import { openUrl } from "../utils/open-url"
import * as fileNavigation from "../features/file-navigation"
import * as externalTools from "../features/external-tools"
import type { FollowLinkContext } from "../features/follow-link"

/** Where `gf`, `gF`, `gx` and `gX` take the link under the cursor. */
export function followLinkContext(ctx: AppKeyContext): FollowLinkContext {
  const openLink = createOpenLink(ctx)
  return {
    setState: ctx.setState,
    getVimState: ctx.getVimState,
    getLineMapping: ctx.getLineMapping,
    render: ctx.render,
    toast: ctx.toast,
    jumpToFile: (candidates, line) => {
      const state = ctx.getState()
      const filename = candidates.find((candidate) => state.files.some((file) => file.filename === candidate))
      if (!filename) return false
      const fileIndex = state.files.findIndex((file) => file.filename === filename)

      // A file marked viewed is folded shut; a link to it means to read it.
      if (ctx.fileFolds.isCollapsed(filename)) {
        ctx.fileFolds.expand([filename])
        ctx.rebuildLineMapping()
      }
      fileNavigation.revealFile(fileIndex, ctx.fileNavContext)

      if (line !== undefined) {
        const visualLine = ctx.getLineMapping().findVisualLineForFileLine(filename, line)
        if (visualLine !== null) {
          ctx.setVimState({ ...ctx.getVimState(), line: visualLine, col: 0, desiredCol: null })
          ctx.ensureCursorVisible()
        }
      }

      ctx.render()
      return true
    },
    openPath: (candidates, line, tmux) => {
      // The handlers open the first reading their checkout has; with none there,
      // the first is the one the fetch-from-GitHub fallback asks for.
      if (tmux) void externalTools.handleOpenPathInTmuxWindow(ctx.externalToolsContext, candidates, line)
      else void externalTools.handleOpenFileAtLine(ctx.externalToolsContext, candidates, line ?? 0)
    },
    openUrl: (url) => {
      openUrl(url)
    },
    copyUrl: (url) => openLink("copy", { label: "link", url }),
  }
}
