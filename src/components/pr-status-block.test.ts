import { describe, expect, test } from "bun:test"
import { splitStatusBlock } from "./pr-status-block"

const INFO = "<small>[ⓘ](https://github.com/DigitecGalaxus/isomorph/blob/master/.github/pull-request-status.md)</small>"

describe("splitStatusBlock", () => {
  test("lifts the risk, its reason and the rule after it out of the body", () => {
    const body = [
      "> 🟡 **Medium risk**",
      `> Changes what a customer sees after requesting a refund; the request itself is unchanged. ${INFO}`,
      "",
      "---",
      "",
      "A refund request that failed showed a success.",
    ].join("\n")
    expect(splitStatusBlock(body)).toEqual({
      status: {
        tags: [{ glyph: "🟡", label: "Medium risk" }],
        lines: ["Changes what a customer sees after requesting a refund; the request itself is unchanged."],
      },
      rest: "A refund request that failed showed a success.",
    })
  })

  test("reads the intent beside the risk, and the ask on its own line", () => {
    const body = [
      "> 🟡 **Medium risk** · 🟣 **Decide**",
      "> Medium only because `yarn.lock` changes; no shop code.",
      `> Team: please **decide** whether we want this. ${INFO}`,
      "",
      "---",
      "Body",
    ].join("\r\n")
    expect(splitStatusBlock(body)).toEqual({
      status: {
        tags: [
          { glyph: "🟡", label: "Medium risk" },
          { glyph: "🟣", label: "Decide" },
        ],
        lines: ["Medium only because yarn.lock changes; no shop code.", "Team: please decide whether we want this."],
      },
      rest: "Body",
    })
  })

  test("leaves a quote that does not open on a risk to the description", () => {
    const body = "> 🟣 **Decide**\n> Something\n\n---\nBody"
    expect(splitStatusBlock(body)).toEqual({ status: null, rest: body })
    const quote = "> As the docs say\n\nBody"
    expect(splitStatusBlock(quote)).toEqual({ status: null, rest: quote })
  })

  test("leaves the body whole when the block is not first", () => {
    const body = "Intro\n\n> 🔴 **High risk**\n> Why"
    expect(splitStatusBlock(body).status).toBeNull()
  })

  test("needs no rule after the block", () => {
    expect(splitStatusBlock("> 🟢 **Low risk**\n> Docs only.\n\nBody")).toEqual({
      status: { tags: [{ glyph: "🟢", label: "Low risk" }], lines: ["Docs only."] },
      rest: "Body",
    })
  })
})
