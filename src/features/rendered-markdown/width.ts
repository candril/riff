import { diffPaneWidthOf, splitShown } from "../../app/diff-layout"
import { paneWidths } from "../../split-view/layout"
import type { RenderedMarkdownState } from "./state"

/**
 * Past this a line of prose is too long to read back from: GitHub caps its
 * column too, whatever the window.
 */
export const MAX_PROSE_WIDTH = 100
const MIN_PROSE_WIDTH = 24
/**
 * The cells beside the text: signs, a line number of up to four digits and
 * its space, the scrollbar. The real gutter is sized from the rows, which
 * are what this width decides, so it is taken at its usual widest instead.
 */
const GUTTER_CELLS = 9

/** The cells a rendered file's prose is reflowed to in a diff pane of `paneWidth`. */
export function renderedTextWidth(paneWidth: number, split: boolean): number {
  // Split draws a rendered file in the new half only.
  const pane = split ? paneWidths(paneWidth).right : paneWidth
  return Math.min(MAX_PROSE_WIDTH, Math.max(MIN_PROSE_WIDTH, pane - GUTTER_CELLS))
}

/**
 * Tells the rendered files the width of the pane they are about to be drawn
 * in; `stale` then says whether any has to be reflowed.
 */
export function measureRenderedPane(
  rendered: Pick<RenderedMarkdownState, "setWidth">,
  columns: Parameters<typeof diffPaneWidthOf>[0],
  screenWidth: number,
  splitRequested: boolean,
  lineCount: number
): void {
  const pane = diffPaneWidthOf(columns, screenWidth)
  rendered.setWidth(renderedTextWidth(pane, splitShown(splitRequested, pane, lineCount)))
}
