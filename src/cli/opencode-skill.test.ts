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

  test("tells the lead to title each subagent with its thread id, whole or its first eight characters, as a token of its own", () => {
    expect(RIFF_THREADS_SKILL).toContain("title must contain the thread id from the header, whole\n  or its first eight characters, as a token of its own")
    expect(RIFF_THREADS_SKILL).toContain("riff thread 3f9c2a1e")
  })

  test("a fix offers to push with the word push, and nothing is pushed unasked", () => {
    expect(RIFF_THREADS_SKILL).toContain('end its one line with "push?"')
    expect(RIFF_THREADS_SKILL).toContain("Never push unasked")
    expect(RIFF_THREADS_SKILL).toContain('"/opencode push"')
    expect(RIFF_THREADS_SKILL).toContain("push everything that is ready")
  })

  test("terse: 👀 on taking it up, ✅ or ❌ and one line when done, text only for questions, no summaries", () => {
    expect(RIFF_THREADS_SKILL).toContain("Taking a thread up: `riff threads react <id> 👀`.")
    expect(RIFF_THREADS_SKILL).toContain('Done: `riff threads react <id> ✅` (❌ when it failed), and a final message of one line at most, e.g. "done in wpupvypy".')
    expect(RIFF_THREADS_SKILL).toContain("Write more only to ask a question you must ask, or to answer one")
    expect(RIFF_THREADS_SKILL).toContain("Never a summary, file list or recap")
    expect(RIFF_THREADS_SKILL).not.toMatch(/two or three short sentences|a few bullets|which files, if any/)
  })

  test("one edit at a time, and riff open", () => {
    expect(RIFF_THREADS_SKILL).toContain("Only one of them edits")
    expect(RIFF_THREADS_SKILL).toContain("riff open <pr-url> [file[:line]]")
  })

  test("opens riff on request: plain riff open lets riff decide; open pr names the PR", () => {
    expect(RIFF_THREADS_SKILL).toContain('"open in riff": plain \`riff open\`; riff decides.')
    expect(RIFF_THREADS_SKILL).toContain("its PR when everything is pushed")
    expect(RIFF_THREADS_SKILL).toContain('"open pr": \`riff open <url of that PR>\`')
    expect(RIFF_THREADS_SKILL).toContain("tmux window to the left of this one")
  })

  test("holds what the terse prompt leaves out: where riff's prompts start, whom to act for, what only a first prompt carries", () => {
    expect(RIFF_THREADS_SKILL).toContain("A prompt that starts with \`riff thread <id>\` comes from riff")
    expect(RIFF_THREADS_SKILL).toContain("Act on the last \`you:\` line")
    expect(RIFF_THREADS_SKILL).toContain("a later one only what was said since your")
    expect(RIFF_THREADS_SKILL).toContain("A reviewer starts or ends a message with\n\`/opencode\` (or \`/oc\`)")
    expect(RIFF_THREADS_SKILL).not.toContain("@opencode")
  })

  test("each subagent is told the rules, its final message being what the thread shows", () => {
    expect(RIFF_THREADS_SKILL).toContain("Tell each subagent these rules: its final message is what riff shows in\nthe thread.")
    expect(RIFF_THREADS_SKILL).toContain("the details stay here in opencode")
  })

  // The skill exists twice on purpose, as skill.test.ts explains for riff-comments.
  test("the plugin's SKILL.md matches the string the CLI installs", async () => {
    const path = join(import.meta.dir, "..", "..", "plugins", "riff", "skills", "riff-threads", "SKILL.md")
    expect(await Bun.file(path).text()).toBe(RIFF_THREADS_SKILL)
  })
})
