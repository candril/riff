import type { AppState } from "../state"
import * as viewFilter from "./view-filter"
import type { SearchState } from "../vim-diff/search-state"
import type { FilePickerState } from "../features/file-picker/state"
import type { CommentsPickerState } from "../features/comments-picker/state"
import type { OccurrencePickerState } from "../features/occurrence-picker/state"
import type { MarksPickerState } from "../features/marks/picker-state"
import type { CommitPickerState } from "../features/commit-picker/state"
import type { ActionMenuState } from "../features/action-menu/state"
import type { PromptSnapshots } from "./frame"
import { ownerOf, type PromptKey } from "./prompt-routing"

export interface PromptModel {
  key: PromptKey
  initialValue: string
  placeholder?: string
}

/**
 * Which prompt is typing right now. One field types at a time, so at most
 * one of these can be open (spec 065).
 */
export function openPromptModel(
  state: AppState,
  searchState: SearchState,
  { filePicker, commentsPicker, occurrencePicker, marksPicker, commitPicker, actionMenu, feed, agentThreads }: PromptSnapshots
): PromptModel | null {
  if (actionMenu) {
    return {
      key: `action-menu:${actionMenu.submenu?.kind ?? ""}`,
      initialValue: actionMenu.query,
      placeholder: "Search",
    }
  }
  if (filePicker) {
    return { key: "file-picker", initialValue: filePicker.query, placeholder: "Type to search…" }
  }
  if (commentsPicker) {
    return { key: "comments-picker", initialValue: commentsPicker.query, placeholder: "Type to search…" }
  }
  if (marksPicker) {
    return { key: "marks-picker", initialValue: marksPicker.query, placeholder: "Type to search…" }
  }
  if (occurrencePicker) {
    return occurrencePicker.narrowing
      ? {
          key: "occurrence-picker:narrow",
          initialValue: occurrencePicker.filter,
          placeholder: "Narrow by path or text, !term to drop…",
        }
      : {
          key: "occurrence-picker:search",
          initialValue: occurrencePicker.query,
          placeholder: "Search the diff…",
        }
  }
  if (commitPicker?.queryInput) {
    return { key: "commit-picker", initialValue: commitPicker.query, placeholder: "Type to search commits…" }
  }

  if (state.inlineCommentOverlay.filterInput) {
    return { key: "comments-filter", initialValue: state.inlineCommentOverlay.filter, placeholder: "filter comments…" }
  }
  if (agentThreads?.open && agentThreads.filterInput) {
    return { key: "agent-filter", initialValue: agentThreads.filter ?? "", placeholder: "filter threads…" }
  }
  if (feed.filterInput) {
    return { key: "feed-filter", initialValue: feed.filter, placeholder: "filter the feed…" }
  }

  if (searchState.active) {
    return {
      // A fresh prompt seeds the field; typing into the same one does not.
      key: `search:${searchState.direction}:${searchState.originalLine}:${searchState.originalCol}`,
      initialValue: searchState.promptValue,
    }
  }

  return null
}

/** Whether a prompt is typing right now, so a frame can tell from state alone. */
export function promptOpenIn(state: AppState, searchState: SearchState, pickers: PromptSnapshots): boolean {
  return openPromptModel(state, searchState, pickers) !== null
}

export type PromptWriteContext = viewFilter.ViewFilterContext & {
  filePicker: Pick<FilePickerState, "setQuery">
  commentsPicker: Pick<CommentsPickerState, "setQuery">
  occurrencePicker: Pick<OccurrencePickerState, "setQuery" | "setFilter">
  marksPicker: Pick<MarksPickerState, "setQuery">
  commitPicker: Pick<CommitPickerState, "setQuery">
  actionMenu: Pick<ActionMenuState, "setQuery">
  /** Incremental search reacting to what the prompt field reports (spec 065). */
  updateSearchPattern: (value: string) => void
}

/** Where what is typed into the prompt `key` goes. */
export function writePrompt(ctx: PromptWriteContext, render: () => void): (key: PromptKey, value: string) => void {
  return (key, value) => {
    switch (ownerOf(key)) {
      case "action-menu":
        ctx.actionMenu.setQuery(value)
        return render()
      case "file-picker":
        ctx.filePicker.setQuery(value)
        return render()
      case "comments-picker":
        ctx.commentsPicker.setQuery(value)
        return render()
      case "marks-picker":
        ctx.marksPicker.setQuery(value)
        return render()
      case "occurrence-picker":
        if (key === "occurrence-picker:narrow") ctx.occurrencePicker.setFilter(value)
        else ctx.occurrencePicker.setQuery(value)
        return render()
      case "commit-picker":
        ctx.commitPicker.setQuery(value)
        return render()
      case "comments-filter":
      case "agent-filter":
      case "feed-filter":
        viewFilter.setFilter(ctx, value)
        return render()
      case "search":
        return ctx.updateSearchPattern(value)
    }
  }
}
