import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { colors, theme } from "../theme"
import { REACTION_META, type ReactionSummary } from "../types"
import type { CommentImage } from "../utils/comment-images"
import { PanelMarkdown, type PanelMarkdownStyle } from "./PanelMarkdown"
import type { FileHeaderModel, ThreadCodeModel, ThreadCommentModel, ThreadModel } from "./thread-panel-model"

/** The header a file's threads sit under, its counts kept whole at the right edge. */
export function FileHeader(props: { file: FileHeaderModel }) {
  return (
    <box flexDirection="row" height={1} marginTop={props.file.gap}>
      <box flexDirection="row" flexShrink={1} overflow="hidden">
        <text fg={theme.overlay0} wrapMode="none">{props.file.dir}</text>
        <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none">{props.file.name}</text>
      </box>
      <box flexGrow={1} />
      <text fg={theme.overlay0} flexShrink={0}>{`  ${props.file.counts}`}</text>
    </box>
  )
}

/**
 * A thread's first row: the anchor over an open thread, or all there is of
 * a folded one. What says where and who keeps to the left and gives way
 * first; the age and the unseen mark keep the right edge.
 */
export function ThreadHeader(props: { thread: ThreadModel }) {
  const header = () => props.thread.header
  const fg = (own: string) => (header().dim ? theme.overlay0 : own)
  const where = () => (
    <>
      <Show when={header().label}>{(label: () => string) => <text fg={fg(theme.subtext1)}>{label()}</text>}</Show>
      <Show when={header().line}>
        {(line: () => string) => (
          <text fg={header().lit ? theme.lavender : fg(theme.lavender)} attributes={header().lit ? TextAttributes.BOLD : 0}>
            {line()}
          </text>
        )}
      </Show>
    </>
  )
  const glyph = (lead: string, trail: string) => (
    <Show when={header().glyph}>
      {(sign: () => { text: string; fg: string }) => <text fg={fg(sign().fg)}>{`${lead}${sign().text}${trail}`}</text>}
    </Show>
  )
  return (
    <box
      flexDirection="row"
      height={1}
      marginTop={header().gap}
      backgroundColor={header().highlighted ? theme.surface0 : undefined}
    >
      <box flexDirection="row" flexShrink={1} overflow="hidden">
        <text fg={header().caretFg}>{header().caret ?? "  "}</text>
        <Show
          when={header().shelf === null}
          fallback={<text fg={theme.overlay0} wrapMode="none">{header().shelf}</text>}
        >
          <Show when={header().folded} fallback={<>{where()}{glyph("  ", " ")}</>}>
            {glyph("", " ")}
            {where()}
          </Show>
          <text fg={fg(theme.blue)}>{`${header().folded || !header().glyph ? "  " : ""}${header().author}`}</text>
          <Show when={header().replies}>
            {(replies: () => string) => <text fg={fg(theme.overlay1)}>{` ${replies()}`}</text>}
          </Show>
          <Show when={header().preview}>
            {(preview: () => string) => <text fg={fg(theme.subtext0)} wrapMode="none">{`  ${preview()}`}</text>}
          </Show>
        </Show>
      </box>
      <box flexGrow={1} />
      <box flexDirection="row" flexShrink={0}>
        {/* Something in this thread arrived since your last visit (spec 069). */}
        <Show when={header().unseen}>
          <text fg={theme.blue}>{" ●"}</text>
        </Show>
        <Show when={header().replying}>
          <text fg={theme.blue}>{" replying"}</text>
        </Show>
        <Show when={header().age}>{(age: () => string) => <text fg={theme.overlay0}>{` ${age()}`}</text>}</Show>
      </box>
    </box>
  )
}

/**
 * The code a thread is on, under its first row. It is on `base`, the
 * diff's own shade, because it is the diff's content shown here (spec 106);
 * a line is cut at the panel's edge rather than wrapped, since it is there
 * to be recognised and the diff beside it has the whole of it.
 */
export function CodeRows(props: { code: ThreadCodeModel }) {
  return (
    <box flexDirection="column" backgroundColor={theme.base} paddingLeft={2} overflow="hidden">
      <For each={props.code.lines}>
        {(line) => (
          <box flexDirection="row" height={1}>
            <text fg={theme.overlay0} flexShrink={0}>{line.number.padStart(props.code.numberWidth)}</text>
            <text fg={SIGN_FG[line.sign]} flexShrink={0}>{` ${line.sign} `}</text>
            <text fg={SIGN_FG[line.sign]} wrapMode="none">{line.text}</text>
          </box>
        )}
      </For>
    </box>
  )
}

const SIGN_FG = { "+": colors.addedFg, "-": colors.removedFg, " ": theme.subtext1 } as const

/**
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
      paddingLeft={comment().indent}
      backgroundColor={comment().highlighted ? theme.surface0 : undefined}
    >
      <box flexDirection="row" height={1}>
        <box flexDirection="row" flexShrink={1} overflow="hidden">
          <text fg={comment().caretFg}>{comment().caret}</text>
          <text fg={fg(theme.blue)}>{comment().author}</text>
          <Show when={comment().status}>
            {(status: () => string) => <text fg={fg(comment().statusFg)}>{` [${status()}]`}</text>}
          </Show>
          <Show when={comment().edited}>
            <text fg={fg(colors.commentPending)}>{" *edited"}</text>
          </Show>
          <Show when={comment().editing}>
            <text fg={theme.yellow}>{" (editing)"}</text>
          </Show>
        </box>
        <box flexGrow={1} />
        <text fg={theme.overlay0} flexShrink={0}>{` ${comment().time}`}</text>
      </box>
      <Show when={comment().bodyText}>
        <box paddingLeft={comment().bodyIndent}>
          <PanelMarkdown
            id={`inline-overlay-body-${comment().key}`}
            text={comment().bodyText}
            style={props.markdown}
            dim={comment().dim}
          />
        </box>
      </Show>
      <ImageRows images={comment().images} indent={comment().bodyIndent} />
      <Show when={comment().reactions}>
        {(reactions: () => ReactionSummary[]) => (
          <box flexDirection="row" height={1} paddingLeft={comment().bodyIndent}>
            <Reactions reactions={reactions()} />
          </box>
        )}
      </Show>
    </box>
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
function Reactions(props: { reactions: ReactionSummary[] }) {
  const shown = () => props.reactions.filter((reaction) => reaction.count > 0 || reaction.viewerHasReacted)
  return (
    <Show when={shown().length > 0}>
      <box flexDirection="row" gap={1}>
        <For each={shown()}>
          {(reaction) => (
            <box flexDirection="row" paddingX={1}>
              <text fg={reaction.viewerHasReacted ? theme.blue : theme.subtext1}>
                {`${REACTION_META[reaction.content].emoji} ${reaction.count}`}
              </text>
            </box>
          )}
        </For>
      </box>
    </Show>
  )
}
