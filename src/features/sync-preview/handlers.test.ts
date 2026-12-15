import { describe, expect, test } from "bun:test"
import { handleOpenSyncPreview } from "./handlers"
import { createSyncPreviewState } from "./state"
import type { AppState } from "../../state"
import type { Comment } from "../../types"

const local: Comment = {
  id: "n",
  filename: "a.ts",
  line: 1,
  side: "RIGHT",
  body: "x",
  createdAt: "2026-01-10T10:00:00Z",
  status: "local",
}

function open(comments: Comment[], edits: number, on?: "comments" | "edits") {
  const syncPreview = createSyncPreviewState()
  handleOpenSyncPreview(
    {
      getState: () => ({ appMode: "pr", comments }) as unknown as AppState,
      setState: () => {},
      render: () => {},
      toast: { show: () => {}, clear: () => {} },
      syncPreview,
      pendingEdits: () => edits,
    },
    on
  )
  return syncPreview.focus()
}

describe("opening the sync preview", () => {
  test("opens on the comments, on the edits when they are all there is, and where Apply edits asks", () => {
    expect(open([local], 2)).toBe("comments")
    expect(open([], 2)).toBe("edits")
    expect(open([], 0)).toBe("comments")
    expect(open([local], 2, "edits")).toBe("edits")
  })
})
