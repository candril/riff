import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { getJjFileContent, getJjOldFileContent, getLocalCommits, getLocalDiff } from "./local"
import { initializeAppState } from "../app/init"

// The caller's jj config could sign, colour or alias trunk() elsewhere; the scratch repo gets its own.
const ENV = ["JJ_CONFIG", "JJ_USER", "JJ_EMAIL"] as const
const saved = new Map(ENV.map((name) => [name, process.env[name]]))

let scratch = ""
let root = ""

const jj = (strings: TemplateStringsArray, ...values: string[]) => $(strings, ...values).cwd(root).quiet()

const write = (file: string, text: string) => writeFile(join(root, file), `${text}\n`)

async function commit(message: string, files: Record<string, string>): Promise<string> {
  for (const [file, text] of Object.entries(files)) await write(file, text)
  await jj`jj commit -m ${message}`
  return (await jj`jj log -r @- --no-graph -T ${"change_id"}`.text()).trim()
}

async function moveTrunk(message: string, files: Record<string, string>): Promise<void> {
  await jj`jj new main@origin`
  await commit(message, files)
  await jj`jj bookmark move main --to @-`
  await jj`jj git push -b main`
}

const changes: Record<"A" | "B" | "R" | "M" | "N" | "T1", string> = { A: "", B: "", R: "", M: "", N: "", T1: "" }

/*
 * main@origin is trunk(), and moves after every fork:
 *
 *   R = merge(A, B)   M = merge(A, T1)   N = merge(A, T2)
 *   A on T0, B on T1, trunk now at T2
 *
 * trunk()..R has two roots, A and B, written on different trunk commits; trunk()..M runs through T1, a commit of
 * trunk's, which `jj diff -r` calls a gap. Neither is rebased onto T2. N merged the current trunk in.
 */
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "riff-jj-fork-point-"))
  root = join(scratch, "repo")
  const config = join(scratch, "config.toml")
  await writeFile(config, `[ui]\ncolor = "never"\npaginate = "never"\n`)
  process.env.JJ_CONFIG = config
  process.env.JJ_USER = "t"
  process.env.JJ_EMAIL = "t@t"

  await $`git init -q --bare ${join(scratch, "remote.git")}`.quiet()
  await $`jj git clone ${join(scratch, "remote.git")} ${root}`.quiet()
  await commit("T0", { "a.txt": "base", "t.txt": "t0" })
  await jj`jj bookmark create main -r @-`
  await jj`jj git push -b main`

  changes.A = await commit("A", { "a.txt": "A" })
  await moveTrunk("T1", { "t.txt": "t1" })
  changes.T1 = (await jj`jj log -r main --no-graph -T ${"change_id"}`.text()).trim()
  changes.B = await commit("B", { "b.txt": "B" })
  await moveTrunk("T2", { "t.txt": "t2" })

  await jj`jj new ${changes.A} ${changes.B}`
  changes.R = await commit("R", { "c.txt": "R" })
  await jj`jj new ${changes.A} ${changes.T1}`
  changes.M = await commit("M", { "m.txt": "M" })
  await jj`jj new ${changes.A} main`
  changes.N = await commit("N", { "n.txt": "N" })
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

describe("a jj range trunk has moved past, with merges and several roots", () => {
  for (const name of ["R", "M"] as const) {
    const target = () => `trunk()..${changes[name]}`

    test(`trunk()..${name}: the combined diff runs from the fork point to ${name}`, async () => {
      const expected = await jj`jj diff --git --from ${`fork_point(trunk() | ${changes[name]})`} --to ${changes[name]}`.text()
      expect(expected).not.toContain("t.txt")
      expect(await inRepo(() => getLocalDiff(target()))).toBe(expected)
    })

    test(`trunk()..${name}: the commit list is exactly the range`, async () => {
      const expected = (await jj`jj log -r ${target()} --no-graph -T ${'commit_id.short(7) ++ "\\n"'}`.text()).trim().split("\n")
      const commits = await inRepo(() => getLocalCommits(target()))
      expect(commits.map((commit) => commit.sha)).toEqual(expected)
    })

    test(`trunk()..${name}: the file reads are the combined diff's two sides`, async () => {
      expect(await inRepo(() => getJjOldFileContent("t.txt", target()))).toBe(
        await jj`jj file show t.txt -r ${`fork_point(trunk() | ${changes[name]})`}`.text(),
      )
      expect(await inRepo(() => getJjOldFileContent("a.txt", target()))).toBe("base\n")
      expect(await inRepo(() => getJjFileContent("a.txt", target()))).toBe("A\n")
    })
  }

  test("trunk()..N, which merged the current trunk in, runs from trunk and shows none of trunk's commits", async () => {
    const expected = await jj`jj diff --git --from ${"trunk()"} --to ${changes.N}`.text()
    expect(expected).not.toContain("t.txt")
    expect(await inRepo(() => getLocalDiff(`trunk()..${changes.N}`))).toBe(expected)
    expect(await inRepo(() => getJjOldFileContent("t.txt", `trunk()..${changes.N}`))).toBe("t2\n")
  })

  test("a range already in trunk is an empty diff, not a jj error", async () => {
    expect(await inRepo(() => getLocalDiff(`trunk()..${changes.T1}`))).toBe("")
    const { state } = await inRepo(() => initializeAppState({ mode: "local", target: `trunk()..${changes.T1}` }))
    expect(state.error).toBeNull()
    expect(state.files).toEqual([])
  })

  test("riff opens a range on the combined view of all its commits, not on one of them", async () => {
    const { state } = await inRepo(() => initializeAppState({ mode: "local", target: `trunk()..${changes.R}` }))
    expect(state.viewingCommit).toBeNull()
    expect(state.viewingCommitScope).toBeNull()
    expect(state.commits.map((commit) => commit.message)).toEqual(["R", "B", "A"])
    expect(state.files.map((file) => file.filename).sort()).toEqual(["a.txt", "b.txt", "c.txt"])
    expect(state.error).toBeNull()
  })
})
