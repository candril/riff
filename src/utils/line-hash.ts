import { createHash } from "node:crypto"

/**
 * What says the line moved: the anchored line as it read when the comment
 * was written, hashed. Trimmed first, so reindenting a block does not
 * invalidate every note in it (spec 083).
 */
export function hashLine(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex").slice(0, 16)
}
