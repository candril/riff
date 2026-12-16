import { afterAll, beforeAll, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { liveTargetOf } from "./local"
import { runCommand } from "./review-head"

const ENV = ["JJ_CONFIG", "JJ_USER", "JJ_EMAIL"] as const
const saved = new Map(ENV.map((name) => [name, process.env[name]]))

let scratch = ""
let root = ""

const jj = (strings: TemplateStringsArray, ...values: string[]) => $(strings, ...values).cwd(root).quiet()
const changeId = async (rev: string) => (await jj`jj log --no-graph -r ${rev} -T change_id`.text()).trim()
const live = (target: string | undefined) => liveTargetOf(target, (argv) => runCommand(argv, root))

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "riff-live-target-"))
  root = join(scratch, "repo")
  const config = join(scratch, "config.toml")
  await writeFile(config, `[revset-aliases]\n"trunk()" = "base"\n`)
  process.env.JJ_CONFIG = config
  process.env.JJ_USER = "t"
  process.env.JJ_EMAIL = "t@t"
  await $`jj git init ${root}`.quiet()
  await writeFile(join(root, "a.txt"), "base\n")
  await jj`jj commit -m base`
  await jj`jj bookmark create base -r @-`
  await writeFile(join(root, "a.txt"), "work\n")
  await jj`jj describe -m work`
})

afterAll(async () => {
  for (const name of ENV) {
    const value = saved.get(name)
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  await rm(scratch, { recursive: true, force: true })
})

test("trunk()..@ and trunk() up to @'s own change are reviewed live", async () => {
  expect(await live("trunk()..@")).toBeUndefined()
  expect(await live(`trunk()..${await changeId("@")}`)).toBeUndefined()
})

test("a range up to a commit below a non-empty @ stays fixed", async () => {
  await writeFile(join(root, "b.txt"), "more\n")
  await jj`jj commit -m more`
  await writeFile(join(root, "c.txt"), "wip\n")
  const below = await changeId("@-")
  expect(await live(`trunk()..${below}`)).toBe(`trunk()..${below}`)
  await jj`jj restore c.txt`
  await rm(join(root, "c.txt"), { force: true })
})

test("once @ is an empty change on top of it, the same range is live: the agent's jj new does not freeze it", async () => {
  const head = await changeId("@-")
  expect((await jj`jj log --no-graph -r @ -T empty`.text()).trim()).toBe("true")
  expect(await live(`trunk()..${head}`)).toBeUndefined()
})

test("other targets come back as they were", async () => {
  expect(await live(undefined)).toBeUndefined()
  expect(await live("@-")).toBe("@-")
  expect(await live("base..@")).toBe("base..@")
  expect(await live("trunk()..@ | base")).toBe("trunk()..@ | base")
  expect(await live("trunk()..nosuchrev")).toBe("trunk()..nosuchrev")
})
