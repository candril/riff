import type { PrInfo } from "../../providers/github/types"
import type { Comment, ConversationRef, ReactionTarget } from "../../types"

/**
 * The PR's conversation as thread panel entries (spec 119): its comments and
 * the summaries of submitted reviews, bots left out. An empty filename and
 * line 0 put them ahead of every code thread, in time order.
 *
 * Memoised on the PR info, so the panel's derivations, which run many times a
 * pass, hand out the same entries and a highlight on one stays on it.
 */
export function conversationEntries(prInfo: PrInfo | null): readonly Comment[] {
  if (!prInfo) return NONE
  const cached = built.get(prInfo)
  if (cached) return cached
  const entries = [...commentEntries(prInfo), ...reviewEntries(prInfo)].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  )
  built.set(prInfo, entries)
  return entries
}

const NONE: readonly Comment[] = []
const built = new WeakMap<PrInfo, readonly Comment[]>()

function commentEntries(prInfo: PrInfo): Comment[] {
  return (prInfo.conversationComments ?? [])
    .filter((comment) => !comment.isBot)
    .map((comment) =>
      entry(`conversation-${comment.id}`, comment.author, comment.body, comment.createdAt, comment.url, {
        kind: "comment",
        githubId: comment.id,
      }, comment.reactions)
    )
}

function reviewEntries(prInfo: PrInfo): Comment[] {
  return (prInfo.reviews ?? []).flatMap((review) => {
    // GitHub's GraphQL names a bot author bare; riff gives it the suffix on load.
    if (review.state === "PENDING" || !review.body?.trim() || review.author.endsWith("[bot]")) return []
    return [
      entry(`review-${review.id}`, review.author, review.body, review.submittedAt ?? "", review.url, {
        kind: "review",
        reviewId: review.databaseId,
        state: review.state,
      }, review.reactions),
    ]
  })
}

function entry(
  id: string,
  author: string,
  body: string,
  createdAt: string,
  url: string | undefined,
  conversation: ConversationRef,
  reactions: Comment["reactions"],
): Comment {
  return {
    id,
    filename: "",
    line: 0,
    side: "RIGHT",
    body,
    createdAt,
    status: "synced",
    author,
    ...(url ? { githubUrl: url } : {}),
    ...(reactions ? { reactions } : {}),
    conversation,
  }
}

/** What `+` reacts to on an entry; null for a review GitHub gave no number. */
export function conversationReactionTarget(prInfo: PrInfo | null, ref: ConversationRef): ReactionTarget | null {
  if (ref.kind === "comment") return { kind: "issue-comment", githubId: ref.githubId }
  if (!prInfo || ref.reviewId === undefined) return null
  return { kind: "review", reviewId: ref.reviewId, prNumber: prInfo.number }
}

/** What an entry's first row says in place of a file and line: the kind of conversation it is. */
export function conversationLabel(ref: ConversationRef): string {
  if (ref.kind === "comment") return "PR comment"
  return `review · ${REVIEW_STATES[ref.state]}`
}

const REVIEW_STATES: Record<Extract<ConversationRef, { kind: "review" }>["state"], string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
}

/** The reply's prefill: the entry quoted, then a blank line to write under. */
export function quoteReply(comment: Comment): string {
  const quoted = comment.body
    .trim()
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n")
  return `${quoted}\n\n`
}
