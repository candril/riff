import type { Comment } from "../types"

/**
 * A thread is a root comment plus all its replies
 */
export interface Thread {
  id: string                    // Root comment's ID
  githubThreadId?: string       // GitHub's node_id for GraphQL API (resolve/unresolve)
  filename: string
  line: number
  comments: Comment[]           // Root + replies, chronological order
  /** Closed as the web shows it: resolved, or its first comment hidden. */
  resolved: boolean
  outdated: boolean             // GitHub flagged this thread as outdated (line moved)
  /** Why GitHub hid the thread's first comment (`outdated`, `duplicate`…). */
  hidden?: string
  /** An agent thread whose line the file no longer has (spec 121). */
  lost?: boolean
}

/**
 * Whether GitHub holds this root's thread open. A local thread has no
 * resolution of its own on GitHub, so it never counts as unresolved, however
 * it is drawn.
 */
export function heldOpen(root: Comment): boolean {
  return !root.inReplyTo && root.isThreadResolved === false
}

/**
 * Whether this root's thread is closed as GitHub's web shows it: resolved,
 * or its first comment hidden, which the web folds away just the same.
 */
export function closedThread(root: Pick<Comment, "isThreadResolved" | "hidden">): boolean {
  return root.isThreadResolved === true || root.hidden !== undefined
}

/**
 * Whether a thread renders collapsed (header only) in the inline comment
 * overlay. `toggledThreadIds` holds the threads the user has flipped away
 * from their default fold state with `za`: resolved threads default to
 * collapsed (keeps long-since-resolved discussions scannable), and so do
 * agent threads whose line is lost, every other
 * thread defaults to expanded. Navigation (display order) and rendering
 * both key off this so j/k only lands on drawn comments.
 */
export function isThreadCollapsed(
  thread: Thread,
  toggledThreadIds: ReadonlySet<string>
): boolean {
  return (thread.resolved || thread.lost === true) !== toggledThreadIds.has(thread.id)
}

/** The folds the reader has changed in the thread panel. */
export interface ThreadFolds {
  /** The threads flipped away from their default fold with `za`. */
  toggledThreadIds: ReadonlySet<string>
  /** The files whose shelf of resolved threads is open. */
  openShelves: ReadonlySet<string>
}

/**
 * What the thread panel lists, top to bottom. A file's open threads come
 * first, in line order; its resolved ones are shelved under them, behind
 * one row that opens to list them, so what is settled never sits between
 * the reader and what is not.
 */
export type PanelItem =
  | { kind: "thread"; thread: Thread; collapsed: boolean }
  | { kind: "shelf"; filename: string; threads: Thread[]; open: boolean; stop: Comment }

export function shelfId(filename: string): string {
  return `resolved-shelf:${filename}`
}

export function panelItems(comments: Comment[], folds: ThreadFolds): PanelItem[] {
  const byFile = new Map<string, Thread[]>()
  for (const thread of groupIntoThreads(comments)) {
    byFile.set(thread.filename, [...(byFile.get(thread.filename) ?? []), thread])
  }
  const items: PanelItem[] = []
  const item = (thread: Thread): PanelItem => ({
    kind: "thread",
    thread,
    collapsed: isThreadCollapsed(thread, folds.toggledThreadIds),
  })
  for (const [filename, threads] of byFile) {
    const resolved = threads.filter((thread) => thread.resolved)
    items.push(...threads.filter((thread) => !thread.resolved).map(item))
    if (resolved.length === 0) continue
    const open = folds.openShelves.has(filename)
    const first = resolved[0]!.comments[0]!
    items.push({
      kind: "shelf",
      filename,
      threads: resolved,
      open,
      stop: {
        id: shelfId(filename),
        filename,
        line: first.line,
        side: first.side,
        body: "",
        createdAt: first.createdAt,
        status: "synced",
        shelf: { resolved: resolved.length },
      },
    })
    if (open) items.push(...resolved.map(item))
  }
  return items
}

/**
 * The entries j/k step through: a shelf's row, a folded thread as its
 * first comment, and every comment of an open thread.
 */
export function panelStops(items: readonly PanelItem[]): Comment[] {
  return items.flatMap((each) =>
    each.kind === "shelf" ? [each.stop] : each.collapsed ? [each.thread.comments[0]!] : each.thread.comments
  )
}

/**
 * The root of the thread `commentId` sits in, walking up its replies the way
 * groupIntoThreads does: a comment whose parent is unknown is a root. Null
 * when `commentId` is not among `comments`.
 */
export function threadRootId(comments: Comment[], commentId: string): string | null {
  const comment = comments.find((c) => c.id === commentId)
  if (!comment) return null
  const parent = comment.inReplyTo ? comments.find((c) => c.id === comment.inReplyTo) : undefined
  return parent ? threadRootId(comments, parent.id) : comment.id
}

/** The comments of the thread rooted at `rootId`, root first; empty when there is no such root. */
export function threadComments(comments: Comment[], rootId: string): Comment[] {
  return groupIntoThreads(comments).find((thread) => thread.id === rootId)?.comments ?? []
}

/**
 * Group comments into threads by file and line.
 * Returns threads sorted by filename, then line number.
 */
export function groupIntoThreads(comments: Comment[]): Thread[] {
  if (comments.length === 0) return []
  
  // Find root comments (no inReplyTo, or inReplyTo points to unknown comment)
  const commentIds = new Set(comments.map(c => c.id))
  const roots = comments.filter(c => !c.inReplyTo || !commentIds.has(c.inReplyTo))
  
  // Build reply map: parentId -> replies
  const replyMap = new Map<string, Comment[]>()
  for (const c of comments) {
    if (c.inReplyTo && commentIds.has(c.inReplyTo)) {
      const replies = replyMap.get(c.inReplyTo) || []
      replies.push(c)
      replyMap.set(c.inReplyTo, replies)
    }
  }
  
  // Build threads from roots
  const threads: Thread[] = roots.map(root => {
    const threadComments = collectReplies(root, replyMap)
    return {
      id: root.id,
      githubThreadId: root.githubThreadId, // For GraphQL resolve/unresolve
      filename: root.filename,
      line: root.line,
      comments: threadComments,
      resolved: closedThread(root),
      outdated: root.outdated ?? false, // Outdated state from root comment
      ...(root.hidden ? { hidden: root.hidden } : {}),
      ...(root.agentPlacement?.kind === "lost" ? { lost: true } : {}),
    }
  })
  
  // Sort by filename, then line
  threads.sort((a, b) => {
    const fileCompare = a.filename.localeCompare(b.filename)
    if (fileCompare !== 0) return fileCompare
    return a.line - b.line
  })
  
  return threads
}

/**
 * Recursively collect a root comment and all its replies in chronological order
 */
function collectReplies(root: Comment, replyMap: Map<string, Comment[]>): Comment[] {
  const result = [root]
  const queue = [root.id]
  
  while (queue.length > 0) {
    const id = queue.shift()!
    const replies = replyMap.get(id) || []
    // Sort replies by creation time
    const sortedReplies = replies.sort((a, b) => 
      a.createdAt.localeCompare(b.createdAt)
    )
    for (const reply of sortedReplies) {
      result.push(reply)
      queue.push(reply.id)
    }
  }
  
  return result
}

/**
 * Count threads per file
 */
export function countThreadsPerFile(threads: Thread[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const thread of threads) {
    counts.set(thread.filename, (counts.get(thread.filename) || 0) + 1)
  }
  return counts
}

/**
 * Get total comment count
 */
export function countComments(threads: Thread[]): number {
  return threads.reduce((sum, t) => sum + t.comments.length, 0)
}
