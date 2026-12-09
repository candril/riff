# The PR Conversation in the Thread Panel

**Status**: Done

**Not built**: P2

## Description

The thread panel (spec 039) lists the comments written on code. What is
said about the PR as a whole — the conversation tab's comments and the
summaries reviewers write when they submit — only shows in the PR overview,
and a reader working through the panel misses it. The all-files panel lists
that conversation too, above the code threads, oldest first. Bots are left
out: their comments are deploy notices and reports, not conversation.

## Out of Scope

- The single-file panel: it is about that file, and stays so
- Bot comments and bot reviews
- Reviews without a summary, and the pending review
- Resolving: a conversation comment has no thread to resolve
- Editing or deleting a review's summary, or anyone else's comment
- Local, unpublished conversation comments: what is written goes straight to GitHub

## Capabilities

### P1

- In PR mode, the all-files panel opens with the PR's conversation: every
  conversation comment, and every submitted review with a summary, whose
  author is not a bot, oldest first, ahead of the code threads. Each is an
  entry of its own under a `PR conversation` header, a comment like any
  other but on no line, so without a gutter; a review says its verdict
  beside its author: `review · approved`, `changes requested`, `commented`
  or `dismissed`.
- They are panel entries like any other: `j`/`k`, `gg`/`G`, `Ctrl-d`/`Ctrl-u`,
  flash and `/` take them in; `H` keeps them, as none is resolved or
  outdated. The header counts open and resolved threads, which they are
  not, so it counts them only where the panel holds nothing else.
- Moving onto one leaves the diff where it is, and the diff lights no
  line for it.
- `Enter` on one opens the PR overview on it, as a link to it does (spec 115).
- `r` replies in the panel's composer, prefilled with the entry quoted; what
  is sent is a new conversation comment on the PR. `R` writes it in
  `$EDITOR`. The composer says `Reply to the conversation`.
- `e` on a conversation comment of your own edits it in the composer, and
  saving sends the edit to GitHub; `d` on one deletes it on GitHub after a
  confirmation. On anything else they say why they do nothing.
- `+` reacts to it, `y` copies its link, `Y` its text, `gx` its links, `O`
  its images.
- `x`, `S`, `c` and `o` do nothing on one, and the hints leave them out.
- After a reply, an edit or a delete the PR info settles with GitHub, as
  after posting from the overview; an edit or a delete shows at once.

### P2

- Conversation comments that arrived since the last visit marked unseen, as
  code comments are (spec 069).

## Technical Notes

- `conversationEntries(prInfo)` in
  `src/features/inline-comment-overlay/conversation.ts` builds the entries
  as `Comment`s carrying `conversation`, with an empty filename and line 0,
  so the panel's sort puts them first and in time order. They never enter
  `state.comments`, so nothing stores, syncs or publishes them.
- `InlineCommentOverlayState.conversation` marks a composer writing to the
  conversation; `saveDraft` hands such a draft to GitHub instead of the
  comment store.
