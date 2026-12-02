import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { readDifft, type DifftOutput } from "./hunks"

export type RunDifft = (filename: string, oldText: string, newText: string) => Promise<DifftOutput | null>

/**
 * Both versions under the file's own name, because difftastic picks its
 * parser from the extension. A missing binary, a failed run or output it
 * did not mean to give all answer null, and the file keeps git's rows.
 */
export const runDifft: RunDifft = async (filename, oldText, newText) => {
  const dir = await mkdtemp(join(tmpdir(), "riff-difft-"))
  try {
    const name = basename(filename)
    const oldPath = join(dir, "old", name)
    const newPath = join(dir, "new", name)
    await Promise.all([mkdir(join(dir, "old")), mkdir(join(dir, "new"))])
    await Promise.all([Bun.write(oldPath, oldText), Bun.write(newPath, newText)])
    const proc = Bun.spawn(["difft", "--display", "json", oldPath, newPath], {
      env: { ...process.env, DFT_UNSTABLE: "yes" },
      stdout: "pipe",
      stderr: "ignore",
    })
    const [text] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return readDifft(JSON.parse(text))
  } catch {
    return null
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
