import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { builtCommit } from "./built-commit"

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "riff-built-commit-"))
  dirs.push(dir)
  return dir
}

function sh(cwd: string, ...cmd: string[]): string {
  const result = Bun.spawnSync(cmd, {
    cwd,
    env: { ...process.env, JJ_USER: "t", JJ_EMAIL: "t@t", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  })
  if (result.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

const jjCommitOf = (cwd: string, rev: string) => sh(cwd, "jj", "log", "-r", rev, "--no-graph", "--ignore-working-copy", "-T", "commit_id.short(8)")

describe("builtCommit", () => {
  test("jj: the working-copy commit with what is on disk, not git's HEAD", () => {
    const dir = repo()
    sh(dir, "jj", "git", "init", "--colocate")
    writeFileSync(join(dir, "a"), "one\n")
    sh(dir, "jj", "commit", "-m", "first")
    writeFileSync(join(dir, "a"), "two\n")

    const stamp = builtCommit(dir)

    expect(stamp).toBe(jjCommitOf(dir, "@"))
    expect(sh(dir, "jj", "diff", "--ignore-working-copy", "--name-only")).toBe("a")
    expect(stamp).not.toBe(sh(dir, "git", "rev-parse", "--short=8", "HEAD"))
  })

  test("jj: an empty @ on one parent names the parent, the change that was built", () => {
    const dir = repo()
    sh(dir, "jj", "git", "init", "--colocate")
    writeFileSync(join(dir, "a"), "one\n")
    sh(dir, "jj", "commit", "-m", "first")

    expect(builtCommit(dir)).toBe(jjCommitOf(dir, "@-"))
  })

  test("git only: HEAD", () => {
    const dir = repo()
    sh(dir, "git", "init", "-q")
    writeFileSync(join(dir, "a"), "one\n")
    sh(dir, "git", "add", "a")
    sh(dir, "git", "commit", "-qm", "first")

    expect(builtCommit(dir)).toBe(sh(dir, "git", "rev-parse", "--short", "HEAD"))
  })

  test("neither: null", () => {
    expect(builtCommit(repo())).toBeNull()
  })
})
