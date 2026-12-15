import { afterEach, expect, test } from "bun:test"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { agentThread } from "../testing/agent-threads"
import { hashLine } from "../utils/line-hash"

// The head after a push: two lines inserted above what the threads were written on, and line 7 gone.
const HEAD = ["export const added1 = 0", "export const added2 = 0", ...Array.from({ length: 10 }, (_, i) => `export const line${i + 1} = ${i + 1}`)]
  .filter((line) => line !== "export const line7 = 7")
const FILE = `diff --git a/src/greet.ts b/src/greet.ts
new file mode 100644
index 0000000..2222222
--- /dev/null
+++ b/src/greet.ts
@@ -0,0 +1,${HEAD.length} @@
${HEAD.map((line) => `+${line}`).join("\n")}
`

const anchoredOn = (line: number) => ({ filename: "src/greet.ts", line, side: "RIGHT" as const, anchorHash: hashLine(`export const line${line} = ${line}`) })
const THREADS = [
  agentThread("moved", { anchor: anchoredOn(3), messages: [{ author: "you", at: "2026-12-14T11:00:00Z", body: "about line three" }] }),
  agentThread("lost", {
    anchor: anchoredOn(7),
    state: "done",
    messages: [
      { author: "you", at: "2026-12-14T11:01:00Z", body: "about line seven" },
      { author: "opencode", at: "2026-12-14T11:02:00Z", body: "seven is handled" },
    ],
  }),
]

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

async function driftedApp() {
  const mounted = await mountApp(FILE, { width: 160, height: 30 })
  app = mounted
  mounted.show({ appMode: "pr", source: "gh:owner/repo#7", selectedFileIndex: 0 })
  mounted.agentThreads.set(THREADS)
  mounted.fileContent.set("src/greet.ts", HEAD.join("\n"), null)
  const keys = keysOn(mounted, { getCommentScope: mounted.ctx.split.commentScope })
  return { mounted, keys, drawn: await mounted.frame() }
}

const cursorContent = (mounted: NonNullable<typeof app>) => mounted.ctx.getLineMapping().getLine(mounted.ctx.getVimState().line)?.content

test("a thread whose line moved is signed on the line it moved to, and a lost one is signed nowhere", async () => {
  const { drawn } = await driftedApp()
  const signed = drawn.split("\n").filter((row) => row.includes("◆"))
  expect(signed).toHaveLength(1)
  expect(signed[0]).toContain("export const line3 = 3")
})

test("the panel says where a thread moved and that a lost one is lost, folded; the stored anchors stay as written", async () => {
  const { mounted, keys } = await driftedApp()
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  const drawn = await mounted.frame()
  expect(drawn).toContain("moved :3 → :5")
  expect(drawn).toContain("⊘ lost")
  // Folded: one row, its latest message and the count, the question above it not drawn.
  expect(drawn).toMatch(/:7 +seven is handled +2 msgs +⊘ lost +✓ done/)
  expect(drawn).not.toContain("about line seven")
  expect(mounted.agentThreads.stored().map((t) => t.anchor?.line)).toEqual([3, 7])
})

test("Enter on a moved thread takes the diff's cursor to the line it moved to", async () => {
  const { mounted, keys } = await driftedApp()
  expect(keys.keymap.runCommand("agentThreads.toggle").ok).toBe(true)
  await mounted.frame()
  expect(cursorContent(mounted)).not.toBe("export const line3 = 3")
  mounted.agentThreads.highlight(0)
  mounted.setup.mockInput.pressEnter()
  await mounted.frame()
  expect(cursorContent(mounted)).toBe("export const line3 = 3")
})
