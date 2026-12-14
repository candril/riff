import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installOpencodeSkill, RIFF_THREADS_SKILL } from "./opencode-skill"
import { runThreadsCli } from "./threads"

describe("riff-threads skill", () => {
  test("install writes SKILL.md under ~/.config/opencode/skills/riff-threads", () => {
    const home = mkdtempSync(join(tmpdir(), "riff-skill-"))
    const path = installOpencodeSkill(home)
    expect(path).toBe(join(home, ".config", "opencode", "skills", "riff-threads", "SKILL.md"))
    expect(readFileSync(path, "utf8")).toBe(RIFF_THREADS_SKILL)
  })

  test("riff threads install-skill installs; anything else is a usage error", async () => {
    const home = mkdtempSync(join(tmpdir(), "riff-skill-"))
    const log = console.log
    const error = console.error
    console.log = () => {}
    console.error = () => {}
    try {
      expect(await runThreadsCli(["install-skill"], { install: () => installOpencodeSkill(home) })).toBe(0)
      expect(await runThreadsCli([])).toBe(2)
    } finally {
      console.log = log
      console.error = error
    }
    expect(readFileSync(join(home, ".config", "opencode", "skills", "riff-threads", "SKILL.md"), "utf8")).toBe(
      RIFF_THREADS_SKILL
    )
  })

  test("is named riff-threads, apart from riff-comments", () => {
    expect(RIFF_THREADS_SKILL).toStartWith("---\nname: riff-threads\n")
  })

  test("tells the lead to title each subagent with its thread id as a whole token", () => {
    expect(RIFF_THREADS_SKILL).toContain("title must contain the thread id as a whole token")
    expect(RIFF_THREADS_SKILL).toContain("riff thread 3f9c2a1e")
  })

  test("a fix offers to push with the word push, and nothing is pushed unasked", () => {
    expect(RIFF_THREADS_SKILL).toContain('offering to push, with the word "push"')
    expect(RIFF_THREADS_SKILL).toContain("Never push unasked")
    expect(RIFF_THREADS_SKILL).toContain('"/opencode push"')
    expect(RIFF_THREADS_SKILL).toContain("push everything that is ready")
  })

  test("one edit at a time, results not transcripts, and riff open", () => {
    expect(RIFF_THREADS_SKILL).toContain("Only one of them edits")
    expect(RIFF_THREADS_SKILL).toContain("no transcript")
    expect(RIFF_THREADS_SKILL).toContain("riff open <pr-url> [file[:line]]")
  })

  test("opens riff on request: the PR this session worked on, else the local changes; open pr finds the PR", () => {
    expect(RIFF_THREADS_SKILL).toContain('"open in riff": \`riff open <pr-url>\`')
    expect(RIFF_THREADS_SKILL).toContain("otherwise \`riff open\` for the local changes")
    expect(RIFF_THREADS_SKILL).toContain('"open pr": \`riff open <url of that PR>\`')
    expect(RIFF_THREADS_SKILL).toContain("tmux window to the left of this one")
  })

  test("holds what the terse prompt leaves out: where riff's prompts start, whom to act for, what only a first prompt carries", () => {
    expect(RIFF_THREADS_SKILL).toContain("A prompt that starts with \`riff thread <id>\` comes from riff")
    expect(RIFF_THREADS_SKILL).toContain("Act on the last \`you:\` line")
    expect(RIFF_THREADS_SKILL).toContain("a later one only what was said since your")
    expect(RIFF_THREADS_SKILL).toContain("A reviewer starts a message with \`/opencode\`\n(or \`/oc\`)")
    expect(RIFF_THREADS_SKILL).not.toContain("@opencode")
  })

  test("replies are short for riff's narrow panel, the outcome first, the details left in opencode", () => {
    expect(RIFF_THREADS_SKILL).toContain("narrow panel")
    expect(RIFF_THREADS_SKILL).toContain("at\nmost two or three short sentences")
    expect(RIFF_THREADS_SKILL).toContain("Lead with the\noutcome: done, not done and why, or the question")
    expect(RIFF_THREADS_SKILL).toContain("the details stay here in opencode")
  })

  // The skill exists twice on purpose, as skill.test.ts explains for riff-comments.
  test("the plugin's SKILL.md matches the string the CLI installs", async () => {
    const path = join(import.meta.dir, "..", "..", "plugins", "riff", "skills", "riff-threads", "SKILL.md")
    expect(await Bun.file(path).text()).toBe(RIFF_THREADS_SKILL)
  })
})
