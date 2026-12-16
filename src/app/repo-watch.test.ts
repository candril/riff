import { afterAll, expect, test } from "bun:test"
import { $ } from "bun"
import { mkdtemp, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { runCommand } from "../providers/review-head"
import { createRepoWatch, repoWatchTarget, type RepoWatchDeps } from "./repo-watch"

const scratches: string[] = []
afterAll(async () => {
  for (const dir of scratches) await rm(dir, { recursive: true, force: true })
})

/** A watch and a clock the test drives by hand. */
function fakes() {
  const listeners: ((name: string | null) => void)[] = []
  let pending: { run: () => void; ms: number } | null = null
  let unwatched = false
  const deps: RepoWatchDeps = {
    watch: (_dir, onEvent) => {
      listeners.push(onEvent)
      return () => void (unwatched = true)
    },
    schedule: (run, ms) => {
      const entry = { run, ms }
      pending = entry
      return () => {
        if (pending === entry) pending = null
      }
    },
  }
  return {
    deps,
    change: (name: string | null = "op") => listeners.forEach((listener) => listener(name)),
    fire: () => {
      const entry = pending
      pending = null
      entry?.run()
    },
    pending: () => pending,
    unwatched: () => unwatched,
  }
}

const ticks = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

test("a burst of operations settles into one reload a second after the last", async () => {
  const fake = fakes()
  let reloads = 0
  createRepoWatch({ dir: "/repo/.jj/repo/op_heads/heads", names: null }, async () => void reloads++, fake.deps)
  fake.change()
  fake.change()
  fake.change()
  expect(fake.pending()?.ms).toBe(1000)
  expect(reloads).toBe(0)
  fake.fire()
  await ticks()
  expect(reloads).toBe(1)
  expect(fake.pending()).toBeNull()
})

test("a change during a reload runs one more after it, never two at once", async () => {
  const fake = fakes()
  let running = 0
  let overlapped = false
  let reloads = 0
  let finish: (() => void) | null = null
  createRepoWatch(
    { dir: "/d", names: null },
    () => {
      reloads++
      if (++running > 1) overlapped = true
      return new Promise<void>((resolve) => {
        finish = () => {
          running--
          resolve()
        }
      })
    },
    fake.deps
  )
  fake.change()
  fake.fire()
  fake.change()
  fake.fire()
  fake.change()
  fake.fire()
  await ticks()
  expect(reloads).toBe(1)
  finish!()
  await ticks()
  expect(fake.pending()).not.toBeNull()
  fake.fire()
  await ticks()
  finish!()
  await ticks()
  expect(reloads).toBe(2)
  expect(overlapped).toBe(false)
  expect(fake.pending()).toBeNull()
})

test("git: only HEAD and the index count; a poke reloads as a change does; stop ends both", async () => {
  const fake = fakes()
  let reloads = 0
  const watch = createRepoWatch({ dir: "/repo/.git", names: ["HEAD", "index"] }, async () => void reloads++, fake.deps)
  fake.change("FETCH_HEAD")
  fake.change("index.lock")
  expect(fake.pending()).toBeNull()
  fake.change("index")
  fake.fire()
  await ticks()
  expect(reloads).toBe(1)
  watch.poke()
  fake.fire()
  await ticks()
  expect(reloads).toBe(2)
  watch.poke()
  watch.stop()
  expect(fake.pending()).toBeNull()
  expect(fake.unwatched()).toBe(true)
  watch.poke()
  expect(fake.pending()).toBeNull()
})

test("jj: the shared repo's op heads, from the main workspace and a secondary one alike, and a jj operation is seen", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "riff-repo-watch-"))
  scratches.push(scratch)
  const root = join(scratch, "repo")
  // The caller's jj config could sign or alias; the scratch repo gets none of it.
  const config = join(scratch, "config.toml")
  await writeFile(config, "")
  const env = { ...process.env, JJ_CONFIG: config, JJ_USER: "t", JJ_EMAIL: "t@t" }
  await $`jj git init ${root}`.env(env).quiet()
  await $`jj workspace add ../second`.cwd(root).env(env).quiet()
  const heads = join(await $`realpath ${root}`.text().then((s) => s.trim()), ".jj", "repo", "op_heads", "heads")

  const main = await repoWatchTarget(root, runCommand)
  const second = await repoWatchTarget(join(scratch, "second"), runCommand)
  expect(main).toEqual({ dir: heads, names: null })
  expect(second?.names).toBeNull()
  expect(await $`realpath ${second!.dir}`.text().then((s) => s.trim())).toBe(heads)

  let resolveReload: () => void = () => {}
  const reloaded = new Promise<void>((resolve) => (resolveReload = resolve))
  const watch = createRepoWatch(main, async () => resolveReload(), { debounceMs: 20 })
  try {
    await $`jj describe -m changed`.cwd(root).env(env).quiet()
    const outcome = await Promise.race([reloaded.then(() => "reloaded"), Bun.sleep(3000).then(() => "timeout")])
    expect(outcome).toBe("reloaded")
  } finally {
    watch.stop()
  }
})

test("git: the git dir, HEAD and index; outside any repository nothing", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "riff-repo-watch-git-"))
  scratches.push(scratch)
  const root = join(scratch, "repo")
  await $`git init -q ${root}`.quiet()
  await writeFile(join(root, "a"), "a")
  const target = await repoWatchTarget(root, runCommand)
  expect(target?.names).toEqual(["HEAD", "index"])
  expect(target?.dir).toBe(await $`git rev-parse --absolute-git-dir`.cwd(root).text().then((s) => s.trim()))

  const bare = await mkdtemp(join(tmpdir(), "riff-repo-watch-none-"))
  scratches.push(bare)
  expect(await repoWatchTarget(bare, runCommand)).toBeNull()
})
