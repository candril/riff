import { test, expect, describe, afterAll } from "bun:test"
import { mkdtemp, mkdir, readFile, writeFile, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { clearOpencodeLink, loadOpencodeLink, saveOpencodeLink } from "./opencode-link"

const roots: string[] = []

afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = process.env.HOME
  const root = await mkdtemp(join(tmpdir(), "riff-opencode-link-"))
  roots.push(root)
  process.env.HOME = root
  try {
    return await run(root)
  } finally {
    process.env.HOME = home
  }
}

const SOURCE = "gh:owner/repo#7"
const session = { sessionID: "ses_1", directory: "/work/repo", service: "http://127.0.0.1:4096" }

describe("opencode link", () => {
  test("is written to the PR's store and read back", async () => {
    await withHome(async (home) => {
      const now = new Date("2026-12-14T10:00:00Z")
      const saved = await saveOpencodeLink(SOURCE, session, now)
      expect(saved).toEqual({ ...session, chosenAt: "2026-12-14T10:00:00.000Z" })
      const file = JSON.parse(await readFile(join(home, ".riff", "gh-owner-repo-7", "opencode.json"), "utf8"))
      expect(file).toEqual(saved)
      expect(await loadOpencodeLink(SOURCE)).toEqual(saved)
    })
  })

  test("a newer choice replaces the old one", async () => {
    await withHome(async () => {
      await saveOpencodeLink(SOURCE, session, new Date("2026-12-14T10:00:00Z"))
      await saveOpencodeLink(SOURCE, { ...session, sessionID: "ses_2" }, new Date("2026-12-14T11:00:00Z"))
      expect(await loadOpencodeLink(SOURCE)).toEqual({
        ...session,
        sessionID: "ses_2",
        chosenAt: "2026-12-14T11:00:00.000Z",
      })
    })
  })

  test("none yet, or an unreadable one, is null", async () => {
    await withHome(async (home) => {
      expect(await loadOpencodeLink(SOURCE)).toBeNull()
      await mkdir(join(home, ".riff", "gh-owner-repo-7"), { recursive: true })
      await writeFile(join(home, ".riff", "gh-owner-repo-7", "opencode.json"), "{broken")
      expect(await loadOpencodeLink(SOURCE)).toBeNull()
      await writeFile(join(home, ".riff", "gh-owner-repo-7", "opencode.json"), JSON.stringify(session))
      expect(await loadOpencodeLink(SOURCE)).toBeNull()
    })
  })

  test("a link riff wrote on its own, with no chosenAt, is no choice; a cleared one is gone", async () => {
    await withHome(async (home) => {
      await mkdir(join(home, ".riff", "gh-owner-repo-7"), { recursive: true })
      const file = join(home, ".riff", "gh-owner-repo-7", "opencode.json")
      await writeFile(file, JSON.stringify({ ...session, seenAt: "2026-12-14T10:00:00.000Z" }))
      expect(await loadOpencodeLink(SOURCE)).toBeNull()
      await saveOpencodeLink(SOURCE, session)
      await clearOpencodeLink(SOURCE)
      expect(await loadOpencodeLink(SOURCE)).toBeNull()
      await clearOpencodeLink(SOURCE)
    })
  })
})
