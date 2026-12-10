import { describe, expect, test } from "bun:test"
import { theme } from "../theme"
import { AUTHOR_PALETTE, authorColour, VIEWER_COLOUR } from "./author-colour"

describe("an author's colour", () => {
  test("is the same every time for the same login", () => {
    for (const login of ["alice", "Nasicus", "dependabot[bot]", "ünïcode-ß"]) {
      expect(authorColour(login, null)).toBe(authorColour(login, null))
      expect(AUTHOR_PALETTE).toContain(authorColour(login, null) as (typeof AUTHOR_PALETTE)[number])
    }
    // Pinned, so a change to the hash or the palette's order is a change someone meant.
    expect(authorColour("alice", null)).toBe(theme.pink)
    expect(authorColour("bob", null)).toBe(theme.teal)
  })

  test("differs for a handful of everyday logins", () => {
    const logins = ["alice", "bob", "carol", "dave", "erin", "Nasicus", "luethis", "candril"]
    expect(new Set(logins.map((login) => authorColour(login, null))).size).toBe(logins.length)
  })

  test("does not depend on the login's case or a leading @", () => {
    expect(authorColour("Nasicus", null)).toBe(authorColour("nasicus", null))
    expect(authorColour("@alice", null)).toBe(authorColour("alice", null))
  })

  test("is green for the viewer: a comment written here, and their own login", () => {
    expect(authorColour("@you", null)).toBe(VIEWER_COLOUR)
    expect(authorColour(undefined, null)).toBe(VIEWER_COLOUR)
    expect(authorColour("", "alice")).toBe(VIEWER_COLOUR)
    expect(authorColour("alice", "alice")).toBe(VIEWER_COLOUR)
    expect(authorColour("Alice", "@alice")).toBe(VIEWER_COLOUR)
    expect(authorColour("bob", "alice")).not.toBe(VIEWER_COLOUR)
  })

  test("is never one of the colours that mean something else", () => {
    for (const taken of [theme.red, theme.yellow, theme.green]) expect(AUTHOR_PALETTE).not.toContain(taken as never)
  })
})
