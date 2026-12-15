import { describe, expect, test } from "bun:test"
import { handleApplyEdits, pushConfirm, type ApplyEditsContext } from "./apply-handler"
import { createEditsState } from "./state"
import { createSyncPreviewState } from "../sync-preview/state"
import { createConfirmState } from "../confirm/state"
import type { ExecOutcome } from "../agent-threads/start-session"
import type { Edit } from "./types"
import type { PushPlan } from "./apply"
import { hashLines } from "../../utils/line-hash"
import { withEditWorkspace } from "./workspace-lock"

const HEAD = "aaaa1111"

function edit(id: string, before: string[], after: string[]): Edit {
  return {
    id,
    kind: "pending",
    path: "src/a.ts",
    base: HEAD,
    startLine: 2,
    endLine: 1 + before.length,
    before,
    after,
    beforeHash: hashLines(before),
    capture: "c",
    created: "2026-12-15T10:00:00Z",
    state: { kind: "pending" },
  }
}

async function harness({ push = { code: 0, stdout: "", stderr: "" } as ExecOutcome, answer = true } = {}) {
  const edits = createEditsState(() => [edit("fits", ["two"], ["TWO"]), edit("gone", ["nope"], ["x"])])
  await edits.load()
  const syncPreview = createSyncPreviewState()
  const confirm = createConfirmState()
  const written: Edit[] = []
  const deleted: string[] = []
  const toasts: string[] = []
  let afterPush = 0
  const ctx: ApplyEditsContext = {
    target: async () => ({ owner: "dg", repo: "shop", number: 7, url: "u", headRef: "feat/x", fork: null, own: false }),
    source: () => "gh:dg/shop#7",
    edits,
    store: {
      writeEdit: async (_source, e) => void written.push(e),
      deleteEdit: async (_source, id) => void deleted.push(id),
    },
    syncPreview,
    confirm: {
      show: (dialog) => {
        confirm.show(dialog)
        queueMicrotask(() => (answer ? dialog.onConfirm() : dialog.onCancel()))
      },
      close: confirm.close,
    },
    toast: { show: (message) => void toasts.push(message) },
    render: () => {},
    afterPush: async () => {
      afterPush++
    },
    deps: {
      findClone: async () => "/src/shop",
      exists: () => true,
      exec: async (argv) => {
        const cmd = argv.join(" ")
        if (cmd.includes("remote_bookmarks") && !cmd.includes("..")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" }
        if (cmd.startsWith("jj log --no-graph -r bookmarks")) return { code: 0, stdout: `${HEAD}\n`, stderr: "" }
        if (cmd.startsWith("jj git push")) return push
        return { code: 0, stdout: "", stderr: "" }
      },
      readFile: async () => "one\ntwo\nthree\n",
      writeFile: async () => {},
      checkouts: async () => [],
    },
  }
  return { ctx, edits, syncPreview, confirm, written, deleted, toasts, afterPush: () => afterPush }
}

describe("apply from the sync preview", () => {
  test("a push deletes what applied, marks what did not, and refetches the PR", async () => {
    const h = await harness()
    await handleApplyEdits(h.ctx)
    expect(h.deleted).toEqual(["fits"])
    expect(h.written.map((e) => [e.id, e.state])).toEqual([["gone", { kind: "failed", reason: "does not apply" }]])
    expect(h.edits.list().map((e) => [e.id, e.state.kind])).toEqual([["gone", "failed"]])
    expect(h.syncPreview.status()).toEqual({ tone: "done", text: "Pushed 1 edit to feat/x, 1 ✗" })
    expect(h.syncPreview.applying()).toBe(false)
    expect(h.confirm.dialog()).toBeNull()
    expect(h.afterPush()).toBe(1)
  })

  test("a refused push keeps every edit that applied pending, and says why", async () => {
    const h = await harness({ push: { code: 1, stdout: "", stderr: "remote: Permission to dg/shop.git denied" } })
    await handleApplyEdits(h.ctx)
    expect(h.deleted).toEqual([])
    expect(h.edits.list().find((e) => e.id === "fits")!.state).toEqual({ kind: "pending" })
    expect(h.syncPreview.status()).toEqual({ tone: "error", text: "jj git push failed: remote: Permission to dg/shop.git denied" })
    expect(h.toasts).toEqual(["jj git push failed: remote: Permission to dg/shop.git denied"])
    expect(h.afterPush()).toBe(0)
  })

  test("declining the push keeps the edits and pushes nothing", async () => {
    const h = await harness({ answer: false })
    await handleApplyEdits(h.ctx)
    expect(h.deleted).toEqual([])
    expect(h.syncPreview.status()).toEqual({ tone: "done", text: "Not pushed; the edits stay pending" })
  })

  test("a fork's PR, or a review that is not a PR, is refused without touching jj", async () => {
    const h = await harness()
    let ran = 0
    h.ctx.target = async () => null
    h.ctx.deps.exec = async () => {
      ran++
      return { code: 0, stdout: "", stderr: "" }
    }
    await handleApplyEdits(h.ctx)
    expect(ran).toBe(0)
    expect(h.syncPreview.status()?.tone).toBe("error")
  })

  test("an apply waits for a ge holding the edit workspace, and says so", async () => {
    const h = await harness()
    let release = () => {}
    const holding = withEditWorkspace("dg/shop", () => new Promise<void>((resolve) => (release = resolve)))
    const steps: string[] = []
    h.ctx.render = () => {
      const status = h.syncPreview.status()
      if (status && steps.at(-1) !== status.text) steps.push(status.text)
    }
    const applying = handleApplyEdits(h.ctx)
    await Promise.resolve()
    await Promise.resolve()
    expect(steps).toContain("Waiting for the edit workspace")
    release()
    await holding
    await applying
    expect(h.deleted).toEqual(["fits"])
  })
})

describe("the push confirm", () => {
  const base: PushPlan = {
    own: true,
    bookmark: "feat/x",
    commits: [
      { changeId: "cccc3333", description: "riff: edits from review" },
      { changeId: "bbbb2222", description: "feat: x" },
    ],
    remainder: { changeId: "cccc3333", description: "riff: edits from review" },
    staleCheckouts: ["/src/agents/shop-pr-7"],
    placed: [],
    unplaced: [],
  }

  test("on your own PR lists the rewritten commits, the new one, the rewrite and the stale checkouts", () => {
    expect(pushConfirm(base)).toEqual({
      title: "Push to feat/x?",
      message: "0 edits absorbed into your commits. The push rewrites feat/x on origin.",
      details: [
        "cccc3333 riff: edits from review  (new)",
        "bbbb2222 feat: x",
        "",
        "Left stale until jj workspace update-stale:",
        "/src/agents/shop-pr-7",
      ].join("\n"),
    })
  })

  test("on someone else's PR names the one commit and the fast-forward", () => {
    const plan: PushPlan = { ...base, own: false, commits: [base.commits[0]!], remainder: null, staleCheckouts: [] }
    expect(pushConfirm(plan).message).toBe("0 edits in one new commit on top of feat/x, pushed as a fast-forward.")
    expect(pushConfirm(plan).details).toBe("cccc3333 riff: edits from review")
  })
})
