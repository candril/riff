import { describe, expect, test } from "bun:test"
import { defaultWorkspaceRoot, jjCloneRoot, type DefaultRootFs, type RootExec } from "./jj-default-root"

const noRecordedPath: RootExec = async (argv, cwd) => {
  if (argv.includes("--name")) return { code: 1, stdout: "", stderr: "Error: Workspace has no recorded path: default\n" }
  return { code: 0, stdout: `${cwd}\n` }
}
const pointers = (map: Record<string, string | "dir">): DefaultRootFs => ({ readRepoPointer: (jjDir) => map[jjDir] ?? null })

describe("defaultWorkspaceRoot", () => {
  test("jj's recorded path for default when it has one", async () => {
    const exec: RootExec = async () => ({ code: 0, stdout: "/src/repo\n" })
    expect(await defaultWorkspaceRoot("/src/agents/x", exec, pointers({}))).toBe("/src/repo")
  })

  test("no recorded path, in a secondary workspace: the checkout whose .jj holds the store its pointer names", async () => {
    const fs = pointers({ "/src/agents/x/.jj": "../../../repo/.jj/repo" })
    expect(await defaultWorkspaceRoot("/src/agents/x", noRecordedPath, fs)).toBe("/src/repo")
    expect(await defaultWorkspaceRoot("/src/agents/x", noRecordedPath, pointers({ "/src/agents/x/.jj": "/abs/repo/.jj/repo" }))).toBe("/abs/repo")
  })

  test("no recorded path, in the checkout that holds the store: that checkout", async () => {
    expect(await defaultWorkspaceRoot("/src/repo", noRecordedPath, pointers({ "/src/repo/.jj": "dir" }))).toBe("/src/repo")
  })

  test("no jj repo: null, and jjCloneRoot says what to run", async () => {
    const exec: RootExec = async () => ({ code: 1, stdout: "", stderr: 'Error: There is no jj repo in "."' })
    expect(await defaultWorkspaceRoot("/src/git-only", exec, pointers({}))).toBeNull()
    expect(await jjCloneRoot("/src/git-only", exec, pointers({}))).toEqual({ failed: "/src/git-only is not a jj repo: run `jj git init --colocate` there" })
  })
})
