/**
 * difftastic's answer per file, for the files riff has read both versions
 * of (spec 120). A file is asked about once per pair of versions; until the
 * answer lands, and when there is none, the file keeps git's rows.
 */

import type { FileContentCache } from "../file-content/state"
import { runDifft, type RunDifft } from "./difft"
import { structuralFile, type StructuralFile } from "./hunks"

export type StructuralDiffState = ReturnType<typeof createStructuralDiffState>

interface Answer {
  oldText: string
  newText: string
  file: StructuralFile | null
}

export function createStructuralDiffState(options: { enabled: boolean; onLanded: () => void; run?: RunDifft }) {
  const run = options.run ?? runDifft
  let enabled = options.enabled
  const answers = new Map<string, Answer>()
  const asking = new Map<string, Answer>()
  // Landing ends in a render, not in a rebuild of the mapping; this is how
  // the render knows the rows it would draw are git's for a file that now has an answer.
  let landed = false

  function ask(filename: string, oldText: string, newText: string): void {
    const question: Answer = { oldText, newText, file: null }
    asking.set(filename, question)
    void run(filename, oldText, newText).then((out) => {
      if (asking.get(filename) !== question) return
      asking.delete(filename)
      answers.set(filename, { oldText, newText, file: out ? structuralFile(oldText, newText, out) : null })
      landed = true
      options.onLanded()
    })
  }

  const same = (a: Answer | undefined, oldText: string, newText: string) =>
    a !== undefined && a.oldText === oldText && a.newText === newText

  /** Ask about every file whose two versions are in hand and have no answer yet. */
  function request(contents: FileContentCache): void {
    if (!enabled) return
    for (const [filename, entry] of Object.entries(contents)) {
      // An added or deleted file has one side: nothing structural to say.
      if (entry.newContent == null || entry.oldContent == null) continue
      if (same(answers.get(filename), entry.oldContent, entry.newContent)) continue
      if (same(asking.get(filename), entry.oldContent, entry.newContent)) continue
      ask(filename, entry.oldContent, entry.newContent)
    }
  }

  return {
    enabled: () => enabled,
    /** Answers already in hand are kept: toggling back draws them at once. */
    toggle(): boolean {
      enabled = !enabled
      return enabled
    },
    /** The answers for the versions in hand. */
    filesFor(contents: FileContentCache): Map<string, StructuralFile> {
      landed = false
      const files = new Map<string, StructuralFile>()
      if (!enabled) return files
      request(contents)
      for (const [filename, entry] of Object.entries(contents)) {
        const answer = answers.get(filename)
        if (answer?.file && same(answer, entry.oldContent ?? "", entry.newContent ?? "")) files.set(filename, answer.file)
      }
      return files
    },
    /**
     * Whether the mapping needs rebuilding for an answer that landed. A file
     * read for its colours lands in a render, not a rebuild, so the render
     * is also where it gets asked about.
     */
    stale(contents: FileContentCache): boolean {
      request(contents)
      return landed
    },
    clear() {
      answers.clear()
      asking.clear()
      landed = false
    },
  }
}
