import { test, expect, describe } from "bun:test"
import { parseArgs, type PathKind } from "./args"

/** A filesystem that knows only what a test says it does. */
const fs = (entries: Record<string, PathKind>) => (path: string) => entries[path] ?? null

const noPaths = fs({})

describe("parseArgs", () => {
  test("no argument is the working copy", () => {
    expect(parseArgs([], noPaths)).toEqual({ type: "local" })
  })

  test("--open and -o ask for a PR", () => {
    expect(parseArgs(["--open"], noPaths)).toEqual({ type: "local", open: true })
    expect(parseArgs(["-o"], noPaths)).toEqual({ type: "local", open: true })
  })

  test("a bare number stays a PR, even where a file of that name exists", () => {
    const parsed = parseArgs(["123"], fs({ "123": "file" }))
    expect(parsed.type).toBe("pr")
    expect(parsed.prNumber).toBe(123)
  })

  test("a path that exists beats a revset", () => {
    const parsed = parseArgs(["main"], fs({ main: "directory" }))
    expect(parsed.type).toBe("files")
    expect(parsed.filesTarget).toEqual({ path: "main", directory: true })
  })

  test("a name no path matches is still a revision", () => {
    expect(parseArgs(["main"], noPaths)).toEqual({ target: "main", type: "local" })
    expect(parseArgs(["HEAD~3"], noPaths).type).toBe("local")
  })

  test("a file opens as a file, a directory as a directory", () => {
    expect(parseArgs(["src/app.ts"], fs({ "src/app.ts": "file" })).filesTarget).toEqual({
      path: "src/app.ts",
      directory: false,
    })
    expect(parseArgs(["."], fs({ ".": "directory" })).filesTarget).toEqual({
      path: ".",
      directory: true,
    })
  })

  test("--render opens a single file, before or after its path, including absolute paths", () => {
    const paths = fs({ "spec.md": "file", "/tmp/a spec.md": "file" })
    for (const args of [["--render", "spec.md"], ["spec.md", "--render"], ["--render", "/tmp/a spec.md"]]) {
      expect(parseArgs(args, paths)).toMatchObject({
        type: "files",
        render: true,
        filesTarget: { directory: false },
      })
    }
    expect(parseArgs(["spec.md"], paths)).not.toHaveProperty("render")
  })

  test("--render does not change directory, PR, revision or default targets", () => {
    for (const target of [".", "123", "pr", "main"]) {
      expect(parseArgs(["--render", target], fs({ ".": "directory" }))).not.toHaveProperty("render")
    }
    expect(parseArgs(["--render"], noPaths)).toEqual({ type: "local" })
    expect(parseArgs(["--render", "-r", "spec.md"], fs({ "spec.md": "file" })).type).toBe("local")
    expect(parseArgs(["--render", "--help"], noPaths).help).toBe(true)
  })

  test("-r forces the revision where both a path and a bookmark exist", () => {
    const both = fs({ main: "directory" })
    expect(parseArgs(["-r", "main"], both)).toEqual({ target: "main", type: "local" })
    expect(parseArgs(["--revision", "main"], both).type).toBe("local")
  })

  test("-r with nothing after it is the working copy, not a crash", () => {
    expect(parseArgs(["-r"], noPaths)).toEqual({ type: "local" })
  })

  test("the PR forms are untouched", () => {
    expect(parseArgs(["gh:facebook/react#1234"], noPaths)).toMatchObject({
      type: "pr",
      owner: "facebook",
      repo: "react",
      prNumber: 1234,
    })
    expect(parseArgs(["pr"], noPaths).type).toBe("pr")
  })

  test("a PR URL's fragment says where to open it (spec 115)", () => {
    expect(parseArgs(["https://github.com/o/r/pull/5/files#discussion_r9"], noPaths)).toEqual({
      target: "https://github.com/o/r/pull/5/files#discussion_r9",
      type: "pr",
      owner: "o",
      repo: "r",
      prNumber: 5,
      link: { kind: "target", target: { kind: "review-comment", githubId: 9 } },
    })
    expect(parseArgs(["https://github.com/o/r/pull/5#nope"], noPaths).link).toEqual({ kind: "unknown", fragment: "nope" })
    expect(parseArgs(["https://github.com/o/r/pull/5"], noPaths)).not.toHaveProperty("link")
  })

  test("a link that is no PR link is an error, never a revision of the local changes", () => {
    for (const target of [
      "https://github.com/DigitecGalaxus/Dg.GalaxusAbos/pull/",
      "https://github.com/o/r/issues/5",
      "github.com/o/r/pull/",
      "https://example.com/x",
    ]) {
      expect(parseArgs([target], noPaths)).toEqual({ type: "local", error: `not a GitHub pull request link: ${target}` })
    }
  })

  test("revsets and branch names stay revisions", () => {
    for (const target of ["main", "trunk()..@", "origin/main", "feat@origin", "branch:feat"]) {
      expect(parseArgs([target], noPaths)).toEqual({ target, type: "local" })
    }
  })
})

describe("--opencode-session", () => {
  test("is taken out wherever it stands, with its id apart or after =", () => {
    expect(parseArgs(["--opencode-session", "ses_1"], noPaths)).toEqual({ type: "local", opencodeSession: "ses_1" })
    expect(parseArgs(["123", "--opencode-session=ses_1"], noPaths)).toMatchObject({ type: "pr", prNumber: 123, opencodeSession: "ses_1" })
    expect(parseArgs(["--opencode-session", "ses_1", "main"], noPaths)).toEqual({ type: "local", target: "main", opencodeSession: "ses_1" })
  })

  test("with no id it is an error", () => {
    expect(parseArgs(["--opencode-session"], noPaths).error).toBe("--opencode-session needs a session id")
    expect(parseArgs(["--opencode-session", "--open"], noPaths).error).toBe("--opencode-session needs a session id")
    expect(parseArgs(["--opencode-session="], noPaths).error).toBe("--opencode-session needs a session id")
  })
})
