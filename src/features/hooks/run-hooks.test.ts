import { describe, expect, test } from "bun:test"
import { mergeConfig } from "../../config/loader"
import { prInfo } from "../../testing/pr-info"
import { runHooks, type HookSpawner } from "./run-hooks"

const pr = prInfo("")

function recorder() {
  const runs: { argv: string[]; env: Record<string, string> }[] = []
  const spawn: HookSpawner = (argv, env) => void runs.push({ argv, env })
  return { runs, spawn }
}

describe("runHooks", () => {
  test("a review runs after_review with the PR in the environment and its URL as the last argument", () => {
    const { runs, spawn } = recorder()
    runHooks("approve", pr, { afterReview: ["cardo", "refresh-pr"] }, spawn)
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

  test("a merge runs after_merge, not after_review; after_action runs for both", () => {
    const { runs, spawn } = recorder()
    const hooks = { afterReview: ["review"], afterMerge: ["merge"], afterAction: ["any"] }
    runHooks("merge", pr, hooks, spawn)
    runHooks("request_changes", pr, hooks, spawn)
    expect(runs.map((run) => `${run.argv[0]} ${run.env.RIFF_EVENT}`)).toEqual([
      "merge merge",
      "any merge",
      "review request_changes",
      "any request_changes",
    ])
  })

  test("no hook configured runs nothing", () => {
    const { runs, spawn } = recorder()
    runHooks("approve", pr, {}, spawn)
    runHooks("merge", pr, { afterReview: ["review"] }, spawn)
    expect(runs).toEqual([])
  })

  test("the array form reaches the program as it stands, never split or interpreted", () => {
    const { runs, spawn } = recorder()
    runHooks("comment", pr, { afterReview: ["notify me", "$(rm -rf ~); echo hi"] }, spawn)
    expect(runs[0]!.argv).toEqual(["notify me", "$(rm -rf ~); echo hi", pr.url])
  })

  test("the string form is split on whitespace only", () => {
    const { runs, spawn } = recorder()
    runHooks("comment", pr, { afterReview: "  cardo   refresh-pr " }, spawn)
    expect(runs[0]!.argv).toEqual(["cardo", "refresh-pr", pr.url])
  })

  test("a hook that cannot start does not stop the next one, or the caller", () => {
    const started: string[] = []
    const spawn: HookSpawner = (argv) => {
      if (argv[0] === "missing") throw new Error("ENOENT")
      started.push(argv[0]!)
    }
    expect(() => runHooks("merge", pr, { afterMerge: ["missing"], afterAction: ["present"] }, spawn)).not.toThrow()
    expect(started).toEqual(["present"])
  })
})

describe("[hooks] in config.toml", () => {
  test("reads after_review, after_merge and after_action as a string or an argv array", () => {
    const config = mergeConfig(
      Bun.TOML.parse(`
[hooks]
after_review = ["cardo", "refresh-pr"]
after_merge = "cardo refresh-pr"
after_action = []
`) as Record<string, unknown>
    )
    expect(config.hooks).toEqual({ afterReview: ["cardo", "refresh-pr"], afterMerge: "cardo refresh-pr" })
  })

  test("is empty without the section", () => {
    expect(mergeConfig({}).hooks).toEqual({})
  })
})
