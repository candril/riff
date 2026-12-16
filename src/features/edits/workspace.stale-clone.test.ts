import { afterAll, beforeAll, expect, test } from "bun:test"
import { $ } from "bun"
import { existsSync } from "fs"
import { mkdtemp, realpath, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { liveStarterDeps } from "../agent-threads/start-session"
import { editWorkspaceDir, prepareEditWorkspace } from "./workspace"

// The caller's jj config could sign, colour or alias elsewhere; the scratch repo gets its own.
const ENV = ["JJ_CONFIG", "JJ_USER", "JJ_EMAIL"] as const
const saved = new Map(ENV.map((name) => [name, process.env[name]]))

let scratch = ""
let clone = ""
let other = ""
let head = ""

beforeAll(async () => {
  scratch = await realpath(await mkdtemp(join(tmpdir(), "riff-stale-clone-")))
  clone = join(scratch, "r")
  other = join(scratch, "agents", "other")
  const config = join(scratch, "config.toml")
  await writeFile(config, "")
  process.env.JJ_CONFIG = config
  process.env.JJ_USER = "t"
  process.env.JJ_EMAIL = "t@t"

  const origin = join(scratch, "origin.git")
  await $`git init --bare -q ${origin}`.quiet()
  await $`jj git init --colocate ${clone}`.quiet()
  await $`jj git remote add origin ${origin}`.cwd(clone).quiet()
  await writeFile(join(clone, "a.txt"), "a\n")
  await $`jj commit -m one`.cwd(clone).quiet()
  await $`jj bookmark create feat/x -r @-`.cwd(clone).quiet()
  await $`jj git push -b feat/x`.cwd(clone).quiet()
  head = (await $`jj log --no-graph -r feat/x@origin -T commit_id`.cwd(clone).text()).trim()

  await $`mkdir -p ${join(scratch, "agents")}`.quiet()
  // As the reader's agents do: another workspace rewrites default@, leaving the clone stale.
  await $`jj workspace add --name other ${other}`.cwd(clone).quiet()
  await writeFile(join(other, "b.txt"), "b\n")
  await $`jj restore --from @ --into default@`.cwd(other).quiet()
})

afterAll(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  if (scratch) await rm(scratch, { recursive: true, force: true })
})

const stale = async (cwd: string) => (await $`jj status`.cwd(cwd).nothrow().quiet()).stderr.toString().includes("working copy is stale")

test("ge's workspace is added though the default clone is stale, which stays as the reader left it", async () => {
  expect(await stale(clone)).toBe(true)

  const outcome = await prepareEditWorkspace(
    { owner: "o", repo: "r", headRef: "feat/x" },
    head,
    { findClone: async () => clone, exec: liveStarterDeps.exec, exists: existsSync, cwd: scratch }
  )

  const directory = editWorkspaceDir(clone, "r")
  expect(outcome).toEqual({ kind: "ready", directory })
  expect(existsSync(join(directory, "a.txt"))).toBe(true)
  const parent = (await $`jj log --no-graph -r @- -T commit_id`.cwd(directory).text()).trim()
  expect(parent).toBe(head)
  expect(await stale(clone)).toBe(true)
})
