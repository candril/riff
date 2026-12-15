import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { getJjFileContent, getJjOldFileContent, jjSidesOf } from "./local"
import { createFileVersionsReader, type FileVersionSources } from "../features/file-content/versions"
import { createFileContentState } from "../features/file-content/state"
import { expandDividerAtCursor } from "../features/file-content/expand-divider"
import { loadFileContent } from "../features/file-content/load"
import { commitsReview } from "../testing/commit-scope"
import type { AppState } from "../state"

// The caller's jj config could sign, colour or alias trunk() elsewhere; the scratch repo gets its own.
const ENV = ["JJ_CONFIG", "JJ_USER", "JJ_EMAIL"] as const
const saved = new Map(ENV.map((name) => [name, process.env[name]]))

let root = ""
let scratch = ""
const shas: Record<"c1" | "c2" | "c3", string> = { c1: "", c2: "", c3: "" }

const jj = (strings: TemplateStringsArray, ...values: string[]) => $(strings, ...values).cwd(root).quiet()

const version = (n: string) => `head\n${n}\nmiddle 1\nmiddle 2\nmiddle 3\nmiddle 4\nmiddle 5\nmiddle 6\nmiddle 7\nmiddle 8\ntail ${n}\n`

async function commit(name: string): Promise<void> {
  await writeFile(join(root, "a.txt"), version(name))
  await jj`jj commit -m ${name}`
}

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "riff-jj-range-"))
  root = join(scratch, "repo")
  const config = join(scratch, "config.toml")
  await writeFile(config, `[revset-aliases]\n"trunk()" = "base"\n`)
  process.env.JJ_CONFIG = config
  process.env.JJ_USER = "t"
  process.env.JJ_EMAIL = "t@t"

  await $`jj git init ${root}`.quiet()
  await commit("zero")
  await jj`jj bookmark create base -r @-`
  for (const name of ["c1", "c2", "c3"] as const) {
    await commit(name)
    shas[name] = (await jj`jj log -r @- --no-graph -T ${"commit_id.short(7)"}`.text()).trim()
  }
  // Uncommitted work past the range: a review of the range must never read it.
  await writeFile(join(root, "a.txt"), version("working copy"))
})

afterAll(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await rm(scratch, { recursive: true, force: true })
})

async function inRepo<T>(read: () => Promise<T>): Promise<T> {
  const cwd = process.cwd()
  process.chdir(root)
  try {
    return await read()
  } finally {
    process.chdir(cwd)
  }
}

const RANGE = "trunk()..@-"

// The jj readers themselves: detectVcs is memoised for the whole test process.
const sources = {
  getFileContent: (filename: string, target?: string) => getJjFileContent(filename, target).catch(() => null),
  getOldFileContent: (filename: string, target?: string) => getJjOldFileContent(filename, target).catch(() => null),
} as unknown as FileVersionSources

function readerFor(state: AppState) {
  return createFileVersionsReader({
    sources,
    getState: () => state,
    head: () => undefined,
    target: RANGE,
    getCommitParentSha: () => Promise.reject(new Error("unexpected getCommitParentSha")),
  })
}

const reviewOf = (viewingCommit: string | null): AppState => ({ ...commitsReview("local"), viewingCommit })

describe("a jj range with several commits", () => {
  test("names its head and where it forked as the two sides", () => {
    expect(jjSidesOf("trunk()..R")).toEqual({
      base: "fork_point(trunk() | (R))",
      head: "coalesce(heads((trunk()..R)), fork_point(trunk() | (R)))",
      live: false,
    })
    expect(jjSidesOf("a..b")).toEqual({
      base: "coalesce(fork_point(heads(parents((a..b)) ~ (a..b))), trunk())",
      head: "coalesce(heads((a..b)), trunk())",
      live: false,
    })
    expect(jjSidesOf("trunk()..R | X").base).toBe("coalesce(fork_point(heads(parents((trunk()..R | X)) ~ (trunk()..R | X))), trunk())")
    expect(jjSidesOf("xyz")).toEqual({ base: "xyz-", head: "xyz", live: false })
    expect(jjSidesOf("@--")).toEqual({ base: "@---", head: "@--", live: false })
    expect(jjSidesOf("feature/v1.2")).toEqual({ base: "feature/v1.2-", head: "feature/v1.2", live: false })
    expect(jjSidesOf()).toEqual({ base: "trunk()", head: "@", live: true })
  })

  test("the combined view reads the range's head and what its oldest change was written on", async () => {
    const result = await inRepo(() => readerFor(reviewOf(null))("a.txt"))
    expect(result).toEqual({ ok: true, newContent: version("c3"), oldContent: version("zero") })

    const diff = await jj`jj diff --git -r ${RANGE}`.text()
    expect(diff).toContain("\n-zero\n")
    expect(diff).toContain("\n+c3\n")
  })

  for (const [name, before] of [["c1", "zero"], ["c2", "c1"], ["c3", "c2"]] as const) {
    test(`commit ${name} on its own reads itself and its parent`, async () => {
      const result = await inRepo(() => readerFor(reviewOf(shas[name]))("a.txt"))
      expect(result).toEqual({ ok: true, newContent: version(name), oldContent: version(before) })
    })
  }

  for (const [label, viewing, newer, older] of [
    ["the combined view", null, "c3", "zero"],
    ["one commit", "c2", "c2", "c1"],
  ] as const) {
    test(`expanding context and the full file read the right versions in ${label}`, async () => {
      const fetchFileVersions = readerFor(reviewOf(viewing && shas[viewing]))

      const expanded = createFileContentState()
      const opened = await inRepo(() =>
        expandDividerAtCursor({
          fileContent: expanded,
          fetchFileVersions,
          dividerKeyAtCursor: () => "a.txt:middle:0",
          rebuildLineMapping: () => {},
          render: () => {},
          revealCursor: () => {},
        }),
      )
      expect(opened).toBe(true)
      expect(expanded.isExpanded("a.txt:middle:0")).toBe(true)
      expect(expanded.entry("a.txt")).toEqual({ newContent: version(newer), oldContent: version(older), loading: false })

      const full = createFileContentState()
      await inRepo(() => loadFileContent({ fileContent: full, fetchFileVersions, render: () => {} }, "a.txt"))
      expect(full.entry("a.txt")).toEqual({ newContent: version(newer), oldContent: version(older), loading: false })
    })
  }
})
