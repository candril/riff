import { For } from "solid-js"
import { theme } from "../theme"
import { PickerFrame, rowBackground } from "./PickerFrame"
import type { SessionPickerModel, SessionPickerRow } from "./session-picker-model"

function SessionRow(props: { row: SessionPickerRow }) {
  return (
    <box flexDirection="row" backgroundColor={rowBackground(props.row.selected)} paddingX={2} width="100%" height={1} gap={2}>
      <text flexShrink={0} wrapMode="none" fg={props.row.titleFg}>{props.row.title}</text>
      <text flexShrink={0} wrapMode="none" fg={props.row.whyFg}>{props.row.why}</text>
      <box flexGrow={1} flexShrink={1} height={1} overflow="hidden">
        <text wrapMode="none" fg={props.row.whereFg}>{props.row.where}</text>
      </box>
      <text flexShrink={0} wrapMode="none" fg={theme.overlay0}>{props.row.age}</text>
    </box>
  )
}

/** The first `/opencode` for a review key, and the palette's Change opencode session: which session it goes to. */
export function SessionPicker(props: { model: SessionPickerModel }) {
  return (
    <PickerFrame
      model={{ ...props.model, count: null }}
      field={<box />}
      fieldText={{ text: props.model.note, fg: theme.subtext0 }}
      width="80%"
      left="10%"
    >
      <For each={props.model.rows}>{(row) => <SessionRow row={row} />}</For>
    </PickerFrame>
  )
}
