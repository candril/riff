import { describe, expect, test } from "bun:test"
import { parseDiff } from "../../utils/diff-parser"
import { DiffLineMapping } from "../../vim-diff/line-mapping"
import { ghostEditsOf } from "../../diff-rows/ghost-rows"
import { handEdit, pendingEdit } from "../../testing/edits"
import { markedLines } from "./marked-lines"
import { drawnEdits, drawnEditsKey, movedNote } from "./drawn"
import { createEditsState } from "./state"
import type { EditPlacement } from "./drift"
import type { Edit } from "./types"
import type { FileContentCache } from "../file-content/state"

const at = (placements: Record<string, EditPlacement>) => (edit: Edit) =>
  placements[edit.id] ?? { kind: "unchecked", startLine: edit.startLine, endLine: edit.endLine }
const notStale = () => false

describe("drawnEdits", () => {
  const edit = pendingEdit("e", "a.ts", 3, ["c"], ["C"])

  test("a moved edit is drawn at its new lines, remembering where it was", () => {
    const [drawn] = drawnEdits([edit], at({ e: { kind: "moved", startLine: 5, endLine: 5, fromStartLine: 3, fromEndLine: 3 } }), notStale)
    expect([drawn!.startLine, drawn!.endLine, drawn!.movedFrom]).toEqual([5, 5, { startLine: 3, endLine: 3 }])
    expect(movedNote(drawn!)).toBe("moved :3 → :5")
  })

  test("a lost edit is not drawn; a stale one only where drift found it", () => {
    expect(drawnEdits([edit], at({ e: { kind: "lost" } }), notStale)).toEqual([])
    expect(drawnEdits([edit], at({}), () => true)).toEqual([])
    expect(drawnEdits([edit], at({ e: { kind: "here", startLine: 3, endLine: 3 } }), () => true)).toHaveLength(1)
  })

  test("a placed hand edit is marked where drift found it, with no capture shift on top", () => {
    const first = handEdit("h1", "a.ts", 1, [], ["x", "y"], { capture: "c" })
    const second = handEdit("h2", "a.ts", 3, ["q"], ["Q"], { capture: "c" })
    const drawn = drawnEdits(
      [first, second],
      at({ h2: { kind: "moved", startLine: 5, endLine: 5, fromStartLine: 3, fromEndLine: 3 } }),
      notStale
    )
    expect(markedLines(drawn).get("h2")).toEqual({ first: 5, count: 1 })
    // Unplaced, the shift of the capture's earlier hunk puts it at the same line.
    expect(markedLines([first, second]).get("h2")).toEqual({ first: 5, count: 1 })
  })

  test("the key changes when an edit moves, not when nothing does", () => {
    const here = drawnEdits([edit], at({}), notStale)
    const moved = drawnEdits([edit], at({ e: { kind: "moved", startLine: 4, endLine: 4, fromStartLine: 3, fromEndLine: 3 } }), notStale)
    expect(drawnEditsKey(here)).toBe(drawnEditsKey(drawnEdits([edit], at({}), notStale)))
    expect(drawnEditsKey(moved)).not.toBe(drawnEditsKey(here))
  })
})

const DIFF = `diff --git a/a.ts b/a.ts
index 1111111..2222222 100644
--- a/a.ts
+++ b/a.ts
@@ -1,5 +1,6 @@
+// added on top
 a
 b
 c
 d
 e
`

describe("an edit the head moved, in the diff", () => {
  test("its ghost rows follow its line, the first carrying `moved :3 → :4` in peach's capture", async () => {
    const edit = pendingEdit("e", "a.ts", 3, ["c"], ["C"], { base: "head1" })
    const contents: FileContentCache = {
      "a.ts": { oldContent: "a\nb\nc\nd\ne\n", newContent: "// added on top\na\nb\nc\nd\ne\n", loading: false },
    } as unknown as FileContentCache
    const edits = createEditsState(() => [edit], () => "head1", () => contents)
    await edits.load()
    const mapping = new DiffLineMapping(parseDiff(DIFF), "all", undefined, { ghostEdits: ghostEditsOf(edits.drawn()) })
    const ghost = mapping.allLines.findIndex((line) => line.type === "ghost")
    const row = mapping.getLine(ghost)!
    expect(mapping.getLine(ghost - 1)?.newLineNum).toBe(4)
    expect(row.content).toBe("C  moved :3 → :4")
    expect(row.ghostNoteAt).toBe(3)
    expect(row.rawLine).toBe("+C")
  })

  test("a lost edit draws no ghost rows and counts as ✗", async () => {
    const edit = pendingEdit("e", "a.ts", 3, ["gone"], ["C"], { base: "head1" })
    const contents = {
      "a.ts": { oldContent: "", newContent: "a\nb\nc\n", loading: false },
    } as unknown as FileContentCache
    const edits = createEditsState(() => [edit], () => "head1", () => contents)
    await edits.load()
    expect(edits.drawn()).toEqual([])
    expect(edits.counts().failed).toBe(1)
    expect(edits.lost().map((e) => e.id)).toEqual(["e"])
  })
})
