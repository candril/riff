import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { theme } from "../theme"
import { REACTION_META, type ReactionSummary } from "../types"
import type { CommentImage } from "../utils/comment-images"
import { PanelMarkdown, type PanelMarkdownStyle } from "./PanelMarkdown"
import type { Segment } from "./pr-info-conversation-parts"
import type { FileHeaderModel, ThreadCommentModel, ThreadRowModel } from "./thread-panel-model"
import { CARET_WIDTH } from "./thread-rows-estimate"

/*
 * The panel's palette (spec 039). Most of it is grey by weight: what is
 * said in `text`, ages and directories in `overlay0`. A few things have a
 * colour, each for one meaning: an author their own, the same wherever they
 * are named; a thread's line lavender, as the diff's cursor line number;
 * green for what is done, peach for outdated, yellow for not yet on GitHub;
 * the unseen dot blue, as in the tree and the feed. The highlight is
 * `surface0` with its caret in blue. While a thread is written in, every
 * other thread gives all of it up for `overlay0`.
 */

/**
 * A run of text in the colours its model gave it, or all in one grey while
 * dimmed. No piece shrinks: in a row too narrow for the run its end is cut
 * off, where shrinking would squeeze the short pieces at its start to
 * nothing first.
 */
export function Segments(props: { segments: readonly Segment[]; dim?: boolean }) {
  return (
    <For each={props.segments}>
      {(segment) => (
        <text fg={props.dim ? theme.overlay0 : segment.fg} wrapMode="none" flexShrink={0}>
          {segment.text}
        </text>
      )}
    </For>
  )
}

/** The header a file's threads sit under, its counts kept whole at the right edge. */
export function FileHeader(props: { file: FileHeaderModel }) {
  return (
    <box flexDirection="row" height={1} marginTop={props.file.gap}>
      <box flexDirection="row" flexShrink={1} overflow="hidden">
        {/* A file at the root has no directories, and an empty text would still take a cell. */}
        <Show when={props.file.dir !== ""}>
          <text fg={theme.overlay0} wrapMode="none">{props.file.dir}</text>
        </Show>
        <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none">{props.file.name}</text>
      </box>
      <box flexGrow={1} />
      <box flexDirection="row" flexShrink={0} paddingLeft={2}>
        <Segments segments={props.file.counts} />
      </box>
    </box>
  )
}

/** A thread's line in its file's gutter. A file with no gutter draws none: an empty text would still take a cell. */
function Gutter(props: { text: string; fg: string }) {
  return (
    <Show when={props.text !== ""}>
      <text fg={props.fg}>{props.text}</text>
    </Show>
  )
}

/** Something here arrived since the reader's last visit (spec 069). */
function UnseenMark(props: { when: boolean }) {
  return (
    <Show when={props.when}>
      <text fg={theme.blue} flexShrink={0}>{" ●"}</text>
    </Show>
  )
}

/**
 * The one row of a folded thread or of a shelf of resolved ones. What says
 * where and who keeps to the left and gives way first; the count of hidden
 * replies and the unseen mark keep the right edge.
 */
export function ThreadRow(props: { row: ThreadRowModel }) {
  const row = () => props.row
  // A resolved thread is said quietly; a dimmed one gives up its author's colour as well.
  const fg = (own: string) => (row().dim || row().muted ? theme.overlay0 : own)
  return (
    <box flexDirection="row" height={1} marginTop={row().gap} backgroundColor={row().highlighted ? theme.surface0 : undefined}>
      <box flexDirection="row" flexShrink={1} overflow="hidden">
        <text fg={row().caretFg}>{row().caret}</text>
        <Show
          when={row().shelf === null}
          fallback={
            <>
              <text fg={row().dim ? theme.overlay0 : theme.green}>{"✓"}</text>
              <text fg={theme.overlay0} wrapMode="none">{` ${row().shelf}`}</text>
            </>
          }
        >
          <Gutter text={row().gutter} fg={fg(theme.lavender)} />
          <Show when={row().author !== ""}>
            <text fg={row().dim ? theme.overlay0 : row().authorFg}>{row().author}</text>
          </Show>
          <Show when={row().preview}>
            {(preview: () => string) => <text fg={fg(theme.overlay1)} wrapMode="none">{`  ${preview()}`}</text>}
          </Show>
        </Show>
      </box>
      <box flexGrow={1} />
      <Show when={row().replies}>
        {(replies: () => string) => <text fg={theme.overlay0} flexShrink={0}>{` ${replies()}`}</text>}
      </Show>
      <Show when={row().status}>
        {(status: () => Segment[]) => (
          <box flexDirection="row" flexShrink={0}>
            <Segments segments={status()} dim={row().dim} />
          </box>
        )}
      </Show>
      <UnseenMark when={row().unseen} />
    </box>
  )
}

/**
 * A comment: who and when on one row, then what was said, in the column
 * past the file's gutter. The blank row over a thread's first comment is a
 * margin: it stands between threads, and the edge hints read a thread's
 * top off its first box. The blank row over a reply is the top of the
 * reply's own box, so a thread marked whole can shade it; the highlight of
 * one comment is on the box inside, and never covers a blank row.
 *
 * Each visual line is its own box with `height: 1` (PRInfoPanel pattern).
 * Without explicit per-row height, OpenTUI's column flex doesn't measure
 * text and the rows stack on row 0 of the comment box. The body is a
 * MarkdownRenderable, which self-measures correctly, so its wrapper box
 * doesn't need a fixed height.
 */
export function CommentRow(props: { comment: ThreadCommentModel; markdown: PanelMarkdownStyle }) {
  const comment = () => props.comment
  const fg = (own: string) => (comment().dim ? theme.overlay0 : own)
  return (
    <box
      flexDirection="column"
      marginTop={comment().reply ? 0 : comment().gap}
      paddingTop={comment().reply ? comment().gap : 0}
      backgroundColor={comment().gapMarked ? theme.surface0 : undefined}
    >
    <box flexDirection="column" backgroundColor={comment().highlighted ? theme.surface0 : undefined}>
      <Show
        when={comment().authorRow}
        fallback={
          // No author row: the caret leads the text's first row, the gutter's cells kept so the text stays in its column.
          <box flexDirection="row" minHeight={1}>
            <text fg={comment().caretFg} flexShrink={0}>{comment().caret}</text>
            <box paddingLeft={comment().bodyIndent - CARET_WIDTH} flexGrow={1}>
              <Show when={comment().bodyText}>
                <CommentBody comment={comment()} markdown={props.markdown} />
              </Show>
            </box>
          </box>
        }
      >
        <box flexDirection="row" height={1}>
          <box flexDirection="row" flexShrink={1} overflow="hidden">
            <text fg={comment().caretFg}>{comment().caret}</text>
            <Gutter text={comment().gutter} fg={fg(theme.lavender)} />
            <text fg={fg(comment().authorFg)} attributes={TextAttributes.BOLD}>{comment().author}</text>
            <Segments segments={comment().notes} dim={comment().dim} />
          </box>
          <box flexGrow={1} />
          <UnseenMark when={comment().unseen} />
          <text fg={theme.overlay0} flexShrink={0}>{` ${comment().time}`}</text>
        </box>
        <Show when={comment().bodyText}>
          <box paddingLeft={comment().bodyIndent}>
            <CommentBody comment={comment()} markdown={props.markdown} />
          </box>
        </Show>
      </Show>
      <ImageRows images={comment().images} indent={comment().bodyIndent} />
      <Show when={comment().reactions || comment().agentReactions?.length}>
        <box flexDirection="row" height={1} paddingLeft={comment().bodyIndent}>
          <Reactions reactions={comment().reactions ?? []} agentReactions={comment().agentReactions ?? []} />
        </box>
      </Show>
    </box>
    </box>
  )
}

function CommentBody(props: { comment: ThreadCommentModel; markdown: PanelMarkdownStyle }) {
  return (
    <PanelMarkdown
      id={`inline-overlay-body-${props.comment.key}`}
      text={props.comment.bodyText}
      style={props.markdown}
      dim={props.comment.dim}
    />
  )
}

/**
 * Stand-in rows for the pictures a comment carries — the panel can't draw
 * them, so it names them and `O` opens them in the browser. Numbered only
 * when there is more than one, since the number is there to tell the reader
 * which of several `O` is about to open.
 */
function ImageRows(props: { images: CommentImage[]; indent: number }) {
  return (
    <For each={props.images}>
      {(image, i) => (
        <box flexDirection="row" height={1} paddingLeft={props.indent}>
          <text fg={theme.overlay0}>{"▣ "}</text>
          <Show when={props.images.length > 1}>
            <text fg={theme.overlay0}>{`${i() + 1}. `}</text>
          </Show>
          <text fg={theme.sapphire}>{image.label}</text>
        </box>
      )}
    </For>
  )
}

/**
 * The comment's reactions as pills. A pill the viewer added is told apart
 * by its text colour, not a background: the emoji renders cleaner without
 * a block of colour behind it (spec 042).
 */
function Reactions(props: { reactions: ReactionSummary[]; agentReactions: string[] }) {
  const pills = () => [
    ...props.reactions
      .filter((reaction) => reaction.count > 0 || reaction.viewerHasReacted)
      .map((reaction) => ({ text: `${REACTION_META[reaction.content].emoji} ${reaction.count}`, fg: reaction.viewerHasReacted ? theme.blue : theme.subtext1 })),
    ...props.agentReactions.map((emoji) => ({ text: `${emoji} 1`, fg: theme.subtext1 })),
  ]
  return (
    <Show when={pills().length > 0}>
      <box flexDirection="row" gap={1}>
        <For each={pills()}>
          {(pill) => (
            <box flexDirection="row" paddingX={1}>
              <text fg={pill.fg}>{pill.text}</text>
            </box>
          )}
        </For>
      </box>
    </Show>
  )
}
