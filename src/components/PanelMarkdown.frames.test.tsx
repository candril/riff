import { afterEach, expect, test } from "bun:test"
import { useRenderer } from "@opentui/solid"
import { bgAt, ints, mountJsx } from "../testing/frame"
import { theme } from "../theme"
import { PanelMarkdown } from "./PanelMarkdown"
import { getSyntaxStyle } from "./pr-info-syntax-style"

let mounted: Awaited<ReturnType<typeof mountJsx>> | null = null
afterEach(async () => {
  await mounted?.dispose()
  mounted = null
})

test("inline code in a PR description is a pill of surface0; a code block's text carries no shade of its own", async () => {
  const text = "The owner is `subscriptions` now.\n\n```\nplain block\n```"
  mounted = await mountJsx(
    () => (
      <box width={60} flexDirection="column">
        <PanelMarkdown id="body" text={text} style={{ fg: theme.text, syntaxStyle: getSyntaxStyle(useRenderer().nativeScene) }} />
      </box>
    ),
    { width: 60, height: 10 }
  )
  const rows = (await mounted.frame()).split("\n")
  const spans = mounted.setup.captureSpans()
  const surface0 = ints(theme.surface0)

  const x = rows[0]!.indexOf("subscriptions")
  expect(x).toBeGreaterThan(-1)
  expect(bgAt(spans, x, 0)).toEqual(surface0)
  expect(bgAt(spans, x + "subscriptions".length - 1, 0)).toEqual(surface0)
  expect(bgAt(spans, x - 2, 0)).not.toEqual(surface0)
  expect(bgAt(spans, x + "subscriptions".length + 1, 0)).not.toEqual(surface0)

  const block = rows.findIndex((row) => row.includes("plain block"))
  expect(block).toBeGreaterThan(-1)
  expect(bgAt(spans, rows[block]!.indexOf("plain"), block)).not.toEqual(surface0)
})
