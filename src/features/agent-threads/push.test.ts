import { expect, test } from "bun:test"
import type { PrInfo } from "../../providers/github/types"
import { createAfterPush } from "./push"

const prInfo = { owner: "owner", repo: "repo", number: 1 } as PrInfo

function setup() {
  const calls: string[] = []
  let release: (() => void) | null = null
  const afterPush = createAfterPush({
    refresh: () => {
      calls.push("refresh")
      return new Promise<void>((resolve) => (release = resolve))
    },
    prInfo: () => prInfo,
    settle: (info, from) => void calls.push(`settle ${info.number} ${from}`),
  })
  const finish = () => {
    const r = release
    release = null
    r?.()
  }
  return { afterPush, calls, finish }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

test("a push reloads the PR, then settles it from the ladder's first wait", async () => {
  const { afterPush, calls, finish } = setup()
  const done = afterPush()
  expect(calls).toEqual(["refresh"])
  finish()
  await done
  expect(calls).toEqual(["refresh", "settle 1 later"])
})

test("pushes during a reload reload once more after it, not alongside", async () => {
  const { afterPush, calls, finish } = setup()
  const done = afterPush()
  void afterPush()
  void afterPush()
  expect(calls).toEqual(["refresh"])
  finish()
  await flush()
  expect(calls).toEqual(["refresh", "settle 1 later", "refresh"])
  finish()
  await done
  expect(calls).toEqual(["refresh", "settle 1 later", "refresh", "settle 1 later"])
})
