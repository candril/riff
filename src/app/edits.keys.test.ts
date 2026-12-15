import { afterEach, describe, expect, test } from "bun:test"
import { KeyEvent, parseKeypress } from "@opentui/core"
import type { AppKeyContext } from "./key-context"
import { mountApp } from "../testing/app-render"
import { keysOn } from "../testing/chat-keys"
import { pendingEdit } from "../testing/edits"
import type { Edit } from "../features/edits/types"

const fileDiff = (name: string) => `diff --git a/${name} b/${name}
index 1111111..2222222 100644
--- a/${name}
+++ b/${name}
@@ -1,4 +1,4 @@
 const a = 1
-const b = 2
+const b = 3
 const c = 4
 const d = 5
`

const DIFF = ["a.ts", "b.ts"].map(fileDiff).join("")

const EDITS: Edit[] = [
  pendingEdit("a3", "a.ts", 3, ["const c = 4"], ["const c = 40"]),
  pendingEdit("b1", "b.ts", 1, ["const a = 1"], ["const a = 10", "const aa = 11"]),
  pendingEdit("b4", "b.ts", 4, ["const d = 5"], []),
]

let app: Awaited<ReturnType<typeof mountApp>> | null = null
afterEach(async () => {
  await app?.dispose()
  app = null
})

/** riff's keys through the real keymap, with the contexts ]e / [e and X reach, as bracket-keys.keys.test.ts wires them. */
async function editsApp(edits: readonly Edit[] = EDITS) {
  app = await mountApp(DIFF, { width: 120, height: 30, edits, head: "head1" })
  app.show({ focusedPanel: "diff" })
  const mounted = app
  const { ctx: render } = mounted
  let keys!: ReturnType<typeof keysOn>
  const vim = () => keys.vimState()
  const setVimState: AppKeyContext["setVimState"] = (next) => keys.setVim(next)
  const rebuildLineMapping = () => mounted.rebuildMapping()
  const fileNavContext = {
    getState: render.getState,
    setState: render.setState,
    fileFolds: mounted.fileFolds,
    getVimState: vim,
    setVimState,
    getLineMapping: render.getLineMapping,
    createLineMapping: rebuildLineMapping,
    ensureCursorVisible: () => {},
    render: mounted.render,
    getHeadSha: () => "head1",
    setHeadSha: () => {},
  } as unknown as AppKeyContext["fileNavContext"]
  keys = keysOn(mounted, {
    rebuildLineMapping,
    fileTreePanel: mounted.fileTreePanel,
    updateFileTreePanel: render.updateFileTreePanel,
    fileNavContext,
    threadMotionContext: {
      getState: render.getState,
      setState: render.setState,
      getVimState: vim,
      setVimState,
      getLineMapping: render.getLineMapping,
      ensureCursorVisible: () => {},
      render: mounted.render,
      fileNavContext,
      visit: mounted.visit,
      composerPickers: mounted.composerPickers,
      codePeek: mounted.codePeek,
    },
  })
  await mounted.frame()
  const press = (sequence: string) =>
    mounted.setup.renderer.keyInput.emit("keypress", new KeyEvent(parseKeypress(sequence, { useKittyKeyboard: true })!))
  const type = (...sequences: string[]) => sequences.forEach(press)
  const cursor = () => {
    const line = render.getLineMapping().getLine(vim().line)
    return { file: line?.filename, type: line?.type, line: line?.newLineNum, content: line?.content }
  }
  return { mounted, keys, type, cursor, vim, render }
}

/** Until the promise chain X starts has settled. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("]e / [e", () => {
  test("walk the edits across files in order, wrapping at either end", async () => {
    const { type, cursor } = await editsApp()
    type("]", "e")
    expect(cursor()).toMatchObject({ file: "a.ts", line: 3 })
    type("]", "e")
    expect(cursor()).toMatchObject({ file: "b.ts", line: 1 })
    type("]", "e")
    expect(cursor()).toMatchObject({ file: "b.ts", line: 4 })
    type("]", "e")
    expect(cursor()).toMatchObject({ file: "a.ts", line: 3 })
    type("[", "e")
    expect(cursor()).toMatchObject({ file: "b.ts", line: 4 })
    type("[", "e")
    expect(cursor()).toMatchObject({ file: "b.ts", line: 1 })
  })
})

describe("X", () => {
  test("asks, and on y drops the edit at the cursor: store, state and ghost rows, the cursor kept on its line", async () => {
    const { mounted, type, cursor, render } = await editsApp()
    type("]", "e", "]", "e")
    expect(cursor()).toMatchObject({ file: "b.ts", line: 1 })
    const ghosts = () => render.getLineMapping().allLines.filter((row) => row.type === "ghost").map((row) => row.content)
    expect(ghosts()).toEqual(["const c = 40", "const a = 10", "const aa = 11"])

    type("X")
    expect(mounted.confirm.dialog()?.title).toBe("Drop Edit")
    type("y")
    await settle()
    expect(mounted.deletedEdits).toEqual(["b1"])
    expect(mounted.edits.list().map((edit) => edit.id)).toEqual(["a3", "b4"])
    expect(ghosts()).toEqual(["const c = 40"])
    expect(cursor()).toMatchObject({ file: "b.ts", line: 1 })
    expect(mounted.confirm.dialog()).toBeNull()
  })

  test("n keeps the edit; X off any edit asks nothing", async () => {
    const { mounted, type, keys, vim } = await editsApp()
    type("]", "e", "X", "n")
    await settle()
    expect(mounted.deletedEdits).toEqual([])
    expect(mounted.edits.list()).toHaveLength(3)
    keys.setVim({ ...vim(), line: 0 })
    type("X")
    expect(mounted.confirm.dialog()).toBeNull()
  })
})

test("the header counts the pending edits, ✗ for one that does not apply, in the whole app's frame", async () => {
  const failed = pendingEdit("f", "a.ts", 2, ["const b = 3"], ["const b = 30"], { state: { kind: "failed", reason: "does not apply" } })
  app = await mountApp(DIFF, { width: 120, height: 12, edits: [...EDITS, failed], head: "head1" })
  app.show()
  const header = (await app.frame()).split("\n")[0]!
  expect(header).toContain("✎ 3 · 1 ✗")
})
