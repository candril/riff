import type { Edit } from "../features/edits/types"
import { hashLines } from "../utils/line-hash"

/** A pending edit on `path` at `head`, replacing `before` at `startLine` with `after`. */
export function pendingEdit(
  id: string,
  path: string,
  startLine: number,
  before: string[],
  after: string[],
  more: Partial<Edit> = {}
): Edit {
  return {
    id,
    kind: "pending",
    path,
    base: "head1",
    startLine,
    endLine: startLine + before.length - 1,
    before,
    after,
    beforeHash: hashLines(before),
    capture: `capture-${id}`,
    created: "2026-12-15T10:00:00Z",
    state: { kind: "pending" },
    ...more,
  }
}

/** A hand edit nvim wrote into the working copy, in local mode. */
export function handEdit(
  id: string,
  path: string,
  startLine: number,
  before: string[],
  after: string[],
  more: Partial<Edit> = {}
): Edit {
  return pendingEdit(id, path, startLine, before, after, { kind: "hand", base: "change1", ...more })
}

/** One file of four lines, line 2 changed: new lines a, b = 3, c, d. */
export const EDIT_DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 const a = 1
-const b = 2
+const b = 3
 const c = 4
 const d = 5
`
