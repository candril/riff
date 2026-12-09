import { describe, expect, spyOn, test } from "bun:test"
import {
  createInitialState,
  openInlineCommentOverlay,
  setInlineCommentInput,
  withPendingComments,
  type AppState,
} from "../../state"
import * as storage from "../../storage/comments"
import { twoThreadsOn } from "../../testing/two-threads"
import { groupIntoThreads } from "../../utils/threads"
import { submitInlineDraft } from "../inline-comment-overlay/handlers"
import type { Comment } from "../../types"
import type { DiffFile } from "../../utils/diff-parser"
import type { PendingReview } from "../../providers/github/types"
import { prInfo } from "../../testing/pr-info"
import { createSyncPreviewState } from "../sync-preview/state"
import { createReviewPreviewState } from "../review-preview/state"
import { createPendingReviewState } from "../review-preview/pending-state"
import { createToastState } from "../toast/state"
import { runHooks } from "../hooks/run-hooks"
import {
  handleConfirmReview,
  handleExecuteSync,
  handleToggleThreadResolved,
  type ResolveCalls,
  type PrOperationsContext,
  type ReviewCalls,
  type SyncCalls,
} from "./handlers"

const edited: Comment = {
  id: "c1",
  filename: "a.ts",
  line: 1,
  side: "RIGHT",
  body: "Looks fine",
  localEdit: "Looks fine, ship it",
  createdAt: "2026-01-01T00:00:00Z",
  status: "synced",
  githubId: 42,
}

function harness(comments: Comment[]) {
  let state: AppState = { ...createInitialState([], [], "test", ""), appMode: "pr", prInfo: prInfo(""), comments }
  const syncPreview = createSyncPreviewState()
  syncPreview.show()
  const reviewPreview = createReviewPreviewState()
  const pendingReview = createPendingReviewState()
  const seen: string[] = []
  const fail = () => {
    throw new Error("only an edit syncs here")
  }
  const reviewCalls: ReviewCalls = {
    getPrHeadSha: fail,
    submitReview: fail,
    getCurrentUser: fail,
    getPrComments: fail,
    saveComment: fail,
    notifyHooks: () => {},
  }
  const toast = createToastState()
  const ctx: PrOperationsContext = {
    getState: () => state,
    setState: (fn) => {
      state = fn(state)
    },
    render: () => {},
    syncPreview,
    reviewPreview,
    pendingReview,
    toast,
    reviewCalls,
    settlePrInfo: () => {},
  }
  const calls: SyncCalls = {
    updateComment: async (owner, repo, id, body) => {
      seen.push(`update ${owner}/${repo} ${id} while ${syncPreview.loading() ? "loading" : "idle"}: ${body}`)
      return { success: true, githubId: id }
    },
    submitReply: fail,
    submitSingleComment: fail,
    getPrHeadSha: fail,
    saveComment: async (comment, source) => {
      seen.push(`save ${comment.id} under ${source}`)
    },
  }
  return { ctx, calls, reviewCalls, syncPreview, reviewPreview, pendingReview, toast, seen, state: () => state }
}

describe("handleExecuteSync", () => {
  test("marks the preview loading while it sends, then closes it", async () => {
    const h = harness([edited])
    await handleExecuteSync(h.ctx, h.calls)
    expect(h.seen).toEqual(["update owner/repo 42 while loading: Looks fine, ship it", "save c1 under test"])
    expect([h.syncPreview.open(), h.syncPreview.loading()]).toEqual([false, false])
    expect(h.state().comments[0]).toMatchObject({ body: "Looks fine, ship it", localEdit: undefined })
    expect(h.toast.current()?.message).toBe("Synced 1 change")
  })

  test("closes the preview at once with nothing to sync", async () => {
    const h = harness([])
    await handleExecuteSync(h.ctx, h.calls)
    expect(h.seen).toEqual([])
    expect(h.syncPreview.open()).toBe(false)
    expect(h.toast.current()).toBeNull()
  })
})

describe("after riff swaps a local review for its branch's pull request", () => {
  const branchPr = prInfo("", { owner: "o", repo: "r", number: 7 })
  const file: DiffFile = { filename: "a.ts", status: "modified", additions: 1, deletions: 0, content: "" }
  const local: Comment = { ...edited, id: "l1", status: "local", githubId: undefined, localEdit: undefined }

  function swapped(comments: Comment[]) {
    const h = harness(comments)
    h.ctx.setState((s) => ({ ...s, appMode: "local", prInfo: null, source: "local-source" }))
    h.ctx.setState((s) => ({ ...s, appMode: "pr", prInfo: branchPr, source: "gh:o/r#7", files: [file] }))
    return h
  }

  test("a sync sends to that pull request and saves under its storage", async () => {
    const h = swapped([edited])
    await handleExecuteSync(h.ctx, h.calls)
    expect(h.seen).toEqual(["update o/r 42 while loading: Looks fine, ship it", "save c1 under gh:o/r#7"])
  })

  test("Submit Review sends to that pull request and saves under its storage", async () => {
    const h = swapped([local])
    h.reviewPreview.show()
    const sent: string[] = []
    h.reviewCalls.getPrHeadSha = async (number, owner, repo) => {
      sent.push(`head ${owner}/${repo}#${number}`)
      return "head"
    }
    h.reviewCalls.submitReview = async (owner, repo, number) => {
      sent.push(`review ${owner}/${repo}#${number}`)
      return { success: true }
    }
    h.reviewCalls.getCurrentUser = async () => "octo"
    h.reviewCalls.getPrComments = async () => []
    h.reviewCalls.saveComment = async (comment, source) => {
      sent.push(`save ${comment.id} under ${source}`)
    }
    h.ctx.settlePrInfo = (pr) => void sent.push(`settle ${pr.owner}/${pr.repo}#${pr.number}`)
    await handleConfirmReview(h.ctx)
    expect(sent).toEqual(["head o/r#7", "review o/r#7", "settle o/r#7", "save l1 under gh:o/r#7"])
  })
})

describe("handleConfirmReview", () => {
  test("with nothing to submit keeps Submit Review open and says what is missing, before any gh call", async () => {
    const h = harness([])
    h.reviewPreview.show()
    await handleConfirmReview(h.ctx)
    expect([h.reviewPreview.open(), h.reviewPreview.loading(), h.reviewPreview.error()]).toEqual([
      true,
      false,
      "Add a comment or summary to submit",
    ])
  })

  function approving(submitted: { success: boolean; error?: string }) {
    const h = harness([])
    h.reviewPreview.show()
    h.reviewPreview.setEvent("APPROVE")
    const runs: { argv: string[]; env: Record<string, string> }[] = []
    h.reviewCalls.getPrHeadSha = async () => "head"
    h.reviewCalls.submitReview = async () => submitted
    h.reviewCalls.getCurrentUser = async () => "octo"
    h.reviewCalls.getPrComments = async () => []
    h.reviewCalls.notifyHooks = (event, pr) =>
      runHooks(event, pr, { afterReview: ["cardo", "refresh-pr"] }, (argv, env) => void runs.push({ argv, env }))
    return { h, runs }
  }

  test("an approval GitHub accepts runs after_review with the PR's URL and environment", async () => {
    const { h, runs } = approving({ success: true })
    await handleConfirmReview(h.ctx)
    expect(runs).toEqual([
      {
        argv: ["cardo", "refresh-pr", "https://github.com/owner/repo/pull/1259"],
        env: {
          RIFF_EVENT: "approve",
          RIFF_PR_URL: "https://github.com/owner/repo/pull/1259",
          RIFF_PR_NUMBER: "1259",
          RIFF_REPO: "owner/repo",
        },
      },
    ])
  })

  test("an approval GitHub refuses runs no hook", async () => {
    const { h, runs } = approving({ success: false, error: "nope" })
    await handleConfirmReview(h.ctx)
    expect(runs).toEqual([])
  })
})

describe("handleConfirmReview with GitHub's pending review", () => {
  const draft: PendingReview = {
    id: 7,
    user: "octo",
    body: "",
    comments: [
      { id: 1, body: "Draft one", path: "a.ts", line: 1, side: "RIGHT" },
      { id: 2, body: "Draft two", path: "a.ts", line: 2, side: "RIGHT" },
    ],
  }
  const pendingIds = (state: AppState) => state.comments.filter((c) => c.status === "pending").map((c) => c.id)

  function withDraft(submitted: { success: boolean; error?: string }) {
    const h = harness([])
    h.ctx.setState((s) => withPendingComments(s, draft))
    h.pendingReview.set(draft)
    h.reviewPreview.show()
    const sent: (number | undefined)[] = []
    h.reviewCalls.getPrHeadSha = async () => "head"
    h.reviewCalls.getCurrentUser = async () => "octo"
    h.reviewCalls.submitReview = async (_owner, _repo, _number, _comments, _sha, _event, _body, pendingReviewId) => {
      sent.push(pendingReviewId)
      return submitted
    }
    return { ...h, sent }
  }

  test("a submit forgets the draft but keeps its comments as synced, and the toast counts them once", async () => {
    const h = withDraft({ success: true })
    await handleConfirmReview(h.ctx)
    expect(h.sent).toEqual([7])
    expect(h.pendingReview.review()).toBeNull()
    expect(pendingIds(h.state())).toEqual([])
    expect(h.state().comments.map((c) => [c.id, c.status, c.githubId, c.body])).toEqual([
      ["pending-1", "synced", 1, "Draft one"],
      ["pending-2", "synced", 2, "Draft two"],
    ])
    expect(h.toast.current()?.message).toBe("Review submitted (2 comments) (merged with pending)")
  })

  test("a second Submit Review does not send the submitted draft's comments again", async () => {
    const h = withDraft({ success: true })
    await handleConfirmReview(h.ctx)
    h.reviewPreview.show()
    await handleConfirmReview(h.ctx)
    expect(h.sent).toEqual([7])
    expect(h.reviewPreview.error()).toBe("Add a comment or summary to submit")
  })

  test("a failed submit keeps the draft and its comments", async () => {
    const h = withDraft({ success: false, error: "nope" })
    let settled = false
    h.ctx.settlePrInfo = () => { settled = true }
    await handleConfirmReview(h.ctx)
    expect(settled).toBe(false)
    expect(h.pendingReview.review()).toBe(draft)
    expect(pendingIds(h.state())).toEqual(["pending-1", "pending-2"])
  })
})

describe("a reply typed on one of two threads on a line", () => {
  test("is sent to GitHub as a reply to that thread's root", async () => {
    const saveComment = spyOn(storage, "saveComment").mockResolvedValue()
    const file: DiffFile = { filename: "a.ts", status: "modified", additions: 1, deletions: 0, content: "" }
    const h = harness(twoThreadsOn("a.ts", 1))
    h.ctx.setState((s) =>
      setInlineCommentInput(openInlineCommentOverlay({ ...s, files: [file] }, "a.ts", 1, "RIGHT", "compose", undefined, "older"), "my reply")
    )
    await submitInlineDraft({
      ...h.ctx,
      getCachedCurrentUser: () => "octo",
      commentDrafts: { forget: () => {} },
      composerPickers: { clear: () => {} },
    })
    saveComment.mockRestore()

    const sent: string[] = []
    h.calls.submitReply = async (_owner, _repo, _number, comment, parentId) => {
      sent.push(`${parentId}: ${comment.body}`)
      return { success: true, githubId: 4442999999 }
    }
    await handleExecuteSync(h.ctx, h.calls)
    expect(sent).toEqual(["4442935764: my reply"])
  })
})

describe("handleToggleThreadResolved", () => {
  const posted: Comment = {
    id: "c9",
    filename: "a.ts",
    line: 4,
    side: "RIGHT",
    body: "this is wrong",
    createdAt: "2026-01-01T00:00:00Z",
    status: "synced",
    githubId: 4697378791,
  }

  function resolveCalls(seen: string[], threads: Awaited<ReturnType<ResolveCalls["getPrThreadStates"]>>): ResolveCalls {
    return {
      getPrThreadStates: async (owner, repo, number) => {
        seen.push(`states ${owner}/${repo}#${number}`)
        return threads
      },
      toggleThreadResolution: async (threadId, resolved) => {
        seen.push(`${resolved ? "unresolve" : "resolve"} ${threadId}`)
        return { success: true, isResolved: !resolved }
      },
      saveComment: async (comment) => {
        seen.push(`save ${comment.id} ${comment.githubThreadId ?? "-"} ${comment.isThreadResolved ?? false}`)
      },
    }
  }

  test("a thread posted from riff, with no thread id yet, is resolved on GitHub", async () => {
    const h = harness([posted])
    const seen: string[] = []
    const calls = resolveCalls(seen, [
      { threadId: "PRRT_x", rootCommentId: 4697378791, isResolved: false, isOutdated: false },
    ])
    await handleToggleThreadResolved(h.ctx, groupIntoThreads([posted])[0]!, calls)
    expect(seen).toEqual([
      "states owner/repo#1259",
      "save c9 PRRT_x false",
      "resolve PRRT_x",
      "save c9 PRRT_x true",
    ])
    expect(h.toast.current()?.message).toBe("Thread resolved")
  })

  test("a posted thread GitHub does not know is not resolved behind its back", async () => {
    const h = harness([posted])
    const seen: string[] = []
    await handleToggleThreadResolved(h.ctx, groupIntoThreads([posted])[0]!, resolveCalls(seen, []))
    expect(seen).toEqual(["states owner/repo#1259"])
    expect(h.state().comments[0]!.isThreadResolved).toBeUndefined()
    expect(h.toast.current()?.type).toBe("error")
  })

  test("a local thread resolves locally, without asking GitHub", async () => {
    const local: Comment = { ...posted, id: "c10", status: "local", githubId: undefined }
    const h = harness([local])
    const seen: string[] = []
    await handleToggleThreadResolved(h.ctx, groupIntoThreads([local])[0]!, resolveCalls(seen, []))
    expect(seen).toEqual(["save c10 - true"])
  })
})
