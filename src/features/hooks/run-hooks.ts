/**
 * Commands the user configures to hear about what riff did to a PR, so a
 * tool beside it (an inbox, a dashboard) can refresh that PR at once
 * instead of on its next poll.
 */

import { loadConfig } from "../../config"
import type { HookCommand, HooksConfig } from "../../config/schema"
import type { PrInfo } from "../../providers/github/types"

export type HookEvent = "approve" | "request_changes" | "comment" | "merge"

export type HookPr = Pick<PrInfo, "owner" | "repo" | "number" | "url">

/** Starts a command and forgets it; a test hands in one that only records. */
export type HookSpawner = (argv: string[], env: Record<string, string>) => void

export type NotifyHooks = (event: HookEvent, pr: HookPr) => void

const REVIEW_EVENTS: readonly HookEvent[] = ["approve", "request_changes", "comment"]

/** The string form is split on whitespace, never handed to a shell: a
 *  command whose arguments hold spaces takes the array form. */
export function hookArgv(command: HookCommand): string[] {
  return typeof command === "string" ? command.trim().split(/\s+/).filter((part) => part !== "") : [...command]
}

export function commandsFor(event: HookEvent, hooks: HooksConfig): HookCommand[] {
  const specific = REVIEW_EVENTS.includes(event) ? hooks.afterReview : hooks.afterMerge
  return [specific, hooks.afterAction].filter((command): command is HookCommand => command !== undefined)
}

export function runHooks(event: HookEvent, pr: HookPr, hooks: HooksConfig, spawn: HookSpawner): void {
  const env = {
    RIFF_EVENT: event,
    RIFF_PR_URL: pr.url,
    RIFF_PR_NUMBER: String(pr.number),
    RIFF_REPO: `${pr.owner}/${pr.repo}`,
  }
  for (const command of commandsFor(event, hooks)) {
    const argv = hookArgv(command)
    if (argv.length === 0) continue
    // A hook is a courtesy to another tool: whatever it does, the action
    // it reports on has already succeeded, and riff carries on.
    try {
      spawn([...argv, pr.url], env)
    } catch {}
  }
}

export const spawnDetached: HookSpawner = (argv, env) => {
  const proc = Bun.spawn(argv, {
    env: { ...process.env, ...env },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  })
  proc.unref()
}

export const notifyHooks: NotifyHooks = (event, pr) => runHooks(event, pr, loadConfig().hooks, spawnDetached)
