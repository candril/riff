import { theme } from "../theme"

/**
 * The colours an author can have. Red, yellow and green are left out: they
 * say removed, pending and done elsewhere in riff, and green is the
 * viewer's own.
 */
export const AUTHOR_PALETTE = [
  theme.blue,
  theme.mauve,
  theme.peach,
  theme.teal,
  theme.pink,
  theme.sapphire,
  theme.flamingo,
  theme.lavender,
] as const

/** The viewer's own colour, whatever their login. */
export const VIEWER_COLOUR = theme.green

/** A login as it is compared: without the `@` a local author is stored with, and in one case, as GitHub compares them. */
const normalised = (author: string) => author.replace(/^@/, "").toLowerCase()

/**
 * FNV-1a over the login, folded so its high bits count too. The seed is
 * one under which a handful of everyday logins land on different colours;
 * any seed would be as stable.
 */
function hash(text: string): number {
  let value = 628
  for (const char of text) {
    value ^= char.codePointAt(0)!
    value = Math.imul(value, 16777619) >>> 0
  }
  return (value ^ (value >>> 16)) >>> 0
}

/**
 * The colour an author is named in: always the same one for the same
 * login, so a reader learns who is who by colour within a review and
 * across them. A comment written here (`@you`, or none) and the viewer's
 * own login are green. With eight colours two authors can share one; the
 * name beside it still tells them apart.
 */
export function authorColour(author: string | undefined, viewer: string | null): string {
  if (isViewer(author, viewer)) return VIEWER_COLOUR
  return AUTHOR_PALETTE[hash(normalised(author ?? "")) % AUTHOR_PALETTE.length]!
}

/** Whether a comment is the viewer's: written here (`@you`, or no author), or under their own login. */
export function isViewer(author: string | undefined, viewer: string | null): boolean {
  const login = normalised(author ?? "")
  return login === "" || login === "you" || (viewer !== null && viewer !== "" && login === normalised(viewer))
}
