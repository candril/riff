import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { existsSync } from "fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import type { Exec } from "../providers/review-head"
import type { Comment } from "../types"
import { loadComments, saveComment } from "./comments"
import { agentThreadsDir } from "./agent-threads"
import { forgetMigrations, keyLocalReview, keyPrReview, keyPrSource, prReviewKey, type KeyContext } from "./review-key-resolve"
import { clearReviewKeys, reviewKeyDir, reviewKeyOf } from "./review-key"
import { loadOpencodeLink, saveOpencodeLink } from "./opencode-link"
import { hasReviewStore, reviewStoreDir, setCheckoutStore } from "./pr-store"

const roots: string[] = []
let savedHome: string | undefined
let root = ""
let home = ""
let checkout = ""

beforeEach(async () => {
  savedHome = process.env.HOME
  root = await mkdtemp(join(tmpdir(), "riff-review-key-"))
  roots.push(root)
  home = join(root, "home")
  checkout = join(root, "repo")
  await mkdir(join(checkout, ".jj"), { recursive: true })
  await mkdir(home, { recursive: true })
  process.env.HOME = home
})
afterEach(() => {
  clearReviewKeys()
  setCheckoutStore("local", null)
  forgetMigrations()
  process.env.HOME = savedHome
})
afterAll(async () => {
  for (const r of roots) await rm(r, { recursive: true, force: true })
})

interface Repo {
  bookmark?: string | null
  /** A remote bookmark on origin only, as a workspace made at a PR's head has. */
  remote?: string | null
  changeId?: string
  /** What `gh pr list --head` answers. */
  prs?: number[]
  /** What `gh pr view` answers. */
  view?: { headRefName: string; headRepositoryOwner?: { login: string } }
  /** The repo's origin is not on GitHub, so nothing keys it. */
  offGithub?: boolean
}

/** jj and gh as the checkout would answer, each call logged. */
function fakeRepo(repo: Repo) {
  const calls: string[] = []
  const exec: Exec = async (argv) => {
    const line = argv.join(" ")
    calls.push(line)
    if (line === "jj root") return { code: 0, stdout: `${checkout}\n` }
    if (line === "jj git remote list")
      return { code: 0, stdout: repo.offGithub ? "origin git@gitlab.example.com:Owner/Repo.git\n" : "origin git@github.com:Owner/Repo.git\n" }
    if (argv[0] === "jj" && argv[1] === "log" && argv[5]?.startsWith("heads(")) {
      if (!repo.bookmark && !repo.remote) return { code: 0, stdout: "" }
      const locals = repo.bookmark ?? ""
      const remotes = [repo.bookmark, repo.remote].filter(Boolean).map((b) => `${b}@origin`).join(",")
      return { code: 0, stdout: `abc123\t${locals}\t${remotes}\n` }
    }
    if (argv[0] === "jj" && argv[1] === "log") return { code: 0, stdout: `${repo.changeId ?? "zzzz"}\n` }
    if (argv[0] === "jj" && argv[1] === "workspace") return { code: 1, stdout: "" }
    if (line.startsWith("gh pr list")) return { code: 0, stdout: JSON.stringify((repo.prs ?? []).map((number) => ({ number }))) }
    if (line.startsWith("gh pr view")) return repo.view ? { code: 0, stdout: JSON.stringify(repo.view) } : { code: 1, stdout: "" }
    return { code: 1, stdout: "" }
  }
  const ctx = (): KeyContext => ({ cwd: checkout, exec, home, bases: [join(checkout, ".riff"), join(home, ".riff")] })
  return { calls, exec, ctx }
}

const comment = (id: string, body: string): Comment =>
  ({ id, filename: "src/a.ts", line: 1, side: "RIGHT", body, createdAt: "2026-12-15T10:00:00Z", status: "local" }) as Comment

test("a PR is keyed by its head branch, a fork's PR not at all", () => {
  expect(prReviewKey({ owner: "o", repo: "r", number: 7, headRef: "feat/x" })).toEqual({ owner: "o", repo: "r", name: "feat/x" })
  expect(prReviewKey({ owner: "o", repo: "r", number: 7, headRef: "feat/x", headRepoOwner: "O" })).toEqual({ owner: "o", repo: "r", name: "feat/x" })
  expect(prReviewKey({ owner: "o", repo: "r", number: 7, headRef: "feat/x", headRepoOwner: "someone" })).toBeNull()
})

test("local changes are keyed by the bookmark, and a bookmark holding / stays one directory", async () => {
  const { ctx } = fakeRepo({ bookmark: "feat/x" })
  const key = await keyLocalReview("local", ctx())
  expect(key).toEqual({ owner: "Owner", repo: "Repo", name: "feat/x" })
  expect(reviewKeyOf("local")).toEqual(key)
  expect(reviewKeyDir(key!, home)).toBe(join(home, ".riff", "owner-repo", "feat%2Fx"))
})

test("a workspace at a PR's head with only the remote bookmark is keyed by it", async () => {
  const { ctx } = fakeRepo({ remote: "feat/x" })
  expect((await keyLocalReview("local", ctx()))?.name).toBe("feat/x")
})

test("without a bookmark the change id names the work, and its store moves under the bookmark once one appears", async () => {
  const repo: Repo = { changeId: "kxyz" }
  const { ctx } = fakeRepo(repo)
  expect((await keyLocalReview("local", ctx()))?.name).toBe("change-kxyz")
  await saveComment(comment("c1", "before the bookmark"), "local")
  const changeDir = reviewKeyDir({ owner: "Owner", repo: "Repo", name: "change-kxyz" }, home)
  expect(existsSync(join(changeDir, "comments"))).toBe(true)

  repo.bookmark = "feat/x"
  expect((await keyLocalReview("local", ctx()))?.name).toBe("feat/x")
  expect(existsSync(changeDir)).toBe(false)
  expect((await loadComments("local")).map((c) => c.body)).toEqual(["before the bookmark"])
})

test("the workspace's pooled local store moves into the key: comments, marks, panels and the chat", async () => {
  const base = join(checkout, ".riff")
  await mkdir(join(base, "comments", "local"), { recursive: true })
  await writeFile(join(base, "comments", "local", "aaaa1111.md"), "---\nid: aaaa1111\nfilename: src/a.ts\nline: 1\nside: RIGHT\nstatus: local\ncreatedAt: 2026-12-15T10:00:00Z\n---\npooled\n")
  await mkdir(join(base, "local"), { recursive: true })
  await writeFile(join(base, "local", "marks.json"), "[]")
  await writeFile(join(base, "local", "chat.json"), "{}")
  const { ctx } = fakeRepo({ bookmark: "feat/x" })
  const key = (await keyLocalReview("local", ctx()))!
  const dir = reviewKeyDir(key, home)
  expect(existsSync(join(dir, "comments", "aaaa1111.md"))).toBe(true)
  expect(existsSync(join(dir, "marks.json"))).toBe(true)
  expect(existsSync(join(dir, "chat.json"))).toBe(true)
  expect(existsSync(join(base, "comments", "local"))).toBe(false)
  expect(existsSync(join(base, "local", "marks.json"))).toBe(false)
})

test("local changes riff cannot key keep agent threads and the opencode link in the checkout's .riff/local, moved into the key once one appears", async () => {
  const repo: Repo = { offGithub: true }
  const { ctx } = fakeRepo(repo)
  expect(await keyLocalReview("local", ctx())).toBeNull()
  const pooled = join(checkout, ".riff", "local")
  expect(hasReviewStore("local")).toBe(true)
  expect(reviewStoreDir("local", home)).toBe(pooled)
  expect(agentThreadsDir("local")).toBe(join(pooled, "agent-threads"))
  await saveOpencodeLink("local", { sessionID: "ses_1", directory: checkout, service: "http://127.0.0.1:4096" })
  await mkdir(join(pooled, "agent-threads", "t1"), { recursive: true })
  await writeFile(join(pooled, "agent-threads", "t1", "thread.md"), "thread")
  expect(existsSync(join(pooled, "opencode.json"))).toBe(true)

  repo.offGithub = false
  repo.bookmark = "feat/x"
  const key = (await keyLocalReview("local", ctx()))!
  const dir = reviewKeyDir(key, home)
  expect(reviewStoreDir("local", home)).toBe(dir)
  expect(existsSync(join(dir, "agent-threads", "t1", "thread.md"))).toBe(true)
  expect((await loadOpencodeLink("local"))?.sessionID).toBe("ses_1")
  expect(existsSync(join(pooled, "opencode.json"))).toBe(false)
})

test("outside a repo unkeyed local changes have no store of their own", async () => {
  const outside = join(root, "plain")
  await mkdir(outside, { recursive: true })
  const exec: Exec = async () => ({ code: 1, stdout: "" })
  expect(await keyLocalReview("local", { cwd: outside, exec, home, bases: [join(home, ".riff")] })).toBeNull()
  expect(hasReviewStore("local")).toBe(false)
})

/** What riff stored under PR 7 before reviews were keyed: comments in the checkout, agent threads and the chat in ~/.riff. */
async function legacyPr7() {
  const legacy = join(home, ".riff", "gh-owner-repo-7")
  await mkdir(join(legacy, "agent-threads", "t1"), { recursive: true })
  await writeFile(join(legacy, "agent-threads", "t1", "thread.md"), "thread")
  await writeFile(join(legacy, "chat.json"), "{}")
  await writeFile(join(legacy, "viewed.json"), "{}")
  const comments = join(checkout, ".riff", "comments", "gh-Owner-Repo-7")
  await mkdir(comments, { recursive: true })
  await writeFile(join(comments, "bbbb2222.md"), "comment")
  return { legacy, comments }
}

test("a PR opened first moves its legacy store into the key; viewed state stays with the PR", async () => {
  const { legacy, comments } = await legacyPr7()
  const { ctx } = fakeRepo({})
  const key = (await keyPrReview("gh:Owner/Repo#7", { owner: "Owner", repo: "Repo", number: 7, headRef: "feat/x" }, ctx()))!
  const dir = reviewKeyDir(key, home)
  expect(await readFile(join(dir, "agent-threads", "t1", "thread.md"), "utf8")).toBe("thread")
  expect(existsSync(join(dir, "chat.json"))).toBe(true)
  expect(existsSync(join(dir, "comments", "bbbb2222.md"))).toBe(true)
  expect(existsSync(comments)).toBe(false)
  expect(existsSync(join(legacy, "viewed.json"))).toBe(true)
  expect(existsSync(join(legacy, "chat.json"))).toBe(false)
  expect(agentThreadsDir("gh:Owner/Repo#7", home)).toBe(join(dir, "agent-threads"))
  expect(JSON.parse(await readFile(join(home, ".riff", "owner-repo", "prs.json"), "utf8"))).toEqual({ prs: { "7": "feat/x" }, asked: [] })
})

test("local mode opened first finds the bookmark's legacy PR through gh, once per bookmark, and moves its store", async () => {
  await legacyPr7()
  const { ctx, calls } = fakeRepo({ bookmark: "feat/x", prs: [7] })
  const key = (await keyLocalReview("local", ctx()))!
  const dir = reviewKeyDir(key, home)
  expect(existsSync(join(dir, "agent-threads", "t1", "thread.md"))).toBe(true)
  expect(existsSync(join(dir, "comments", "bbbb2222.md"))).toBe(true)
  expect(calls.filter((c) => c.startsWith("gh pr list"))).toEqual([
    "gh pr list --head feat/x --state all --json number --limit 20 --repo Owner/Repo",
  ])
  expect(JSON.parse(await readFile(join(home, ".riff", "owner-repo", "prs.json"), "utf8"))).toEqual({ prs: { "7": "feat/x" }, asked: ["feat/x"] })
})

test("a bookmark gh has no PR for is asked about once, not on every launch", async () => {
  await legacyPr7()
  const repo = fakeRepo({ bookmark: "feat/other", prs: [] })
  await keyLocalReview("local", repo.ctx())
  forgetMigrations()
  await keyLocalReview("local", repo.ctx())
  expect(repo.calls.filter((c) => c.startsWith("gh pr list"))).toHaveLength(1)
  expect(existsSync(join(home, ".riff", "gh-owner-repo-7", "chat.json"))).toBe(true)
})

test("riff threads --pr keys a PR from the index, else from gh pr view; a fork's PR stays unkeyed", async () => {
  const fork = fakeRepo({ view: { headRefName: "patch-1", headRepositoryOwner: { login: "someone" } } })
  expect(await keyPrSource("gh:Owner/Repo#9", fork.ctx())).toBeNull()
  expect(reviewKeyOf("gh:Owner/Repo#9")).toBeNull()

  const own = fakeRepo({ view: { headRefName: "feat/x", headRepositoryOwner: { login: "Owner" } } })
  expect((await keyPrSource("gh:Owner/Repo#7", own.ctx()))?.name).toBe("feat/x")
  const again = fakeRepo({})
  expect((await keyPrSource("gh:Owner/Repo#7", again.ctx()))?.name).toBe("feat/x")
  expect(again.calls.filter((c) => c.startsWith("gh"))).toEqual([])
})
