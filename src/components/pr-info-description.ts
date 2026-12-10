import type { PrInfo } from "../providers/github/types"
import { extractCommentImages } from "../utils/comment-images"
import { reactionPills, type Segment } from "./pr-info-conversation-parts"
import { splitStatusBlock } from "./pr-status-block"

/**
 * What the PR info panel's description shows. `body` is null when the PR
 * says nothing; its text is empty when the body was only pictures, which are
 * named rather than drawn. `cursorLine` is the line under the cursor, when
 * the cursor is in the description and below its header.
 */
export interface DescriptionModel {
  body: { text: string; images: string[] } | null
  reactions: Segment[]
  cursorLine: number | null
}

export function descriptionModel(
  prInfo: Pick<PrInfo, "body" | "bodyReactions">,
  { cursor, active }: { cursor: number; active: boolean }
): DescriptionModel {
  const text = descriptionText(prInfo.body)
  const extracted = text.trim() ? extractCommentImages(text) : null
  return {
    body: extracted && { text: extracted.text, images: extracted.images.map((image) => image.label) },
    reactions: reactionPills(prInfo.bodyReactions),
    cursorLine: active && cursor >= 0 ? cursor : null,
  }
}

/** The description as the panel shows it: without the status block, which the meta row carries. */
export function descriptionText(body: string | null | undefined): string {
  return body ? splitStatusBlock(body).rest : ""
}
