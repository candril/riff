import { homedir } from "os"
import { join } from "path"
import { sourceToDir } from "./resolve"

export const isPrSource = (source: string): boolean => source.startsWith("gh:")

/**
 * A PR's own store: `~/.riff/<dir>`, whatever directory riff runs from and
 * whatever `storage.*` says. A PR is the same one from any checkout, or none,
 * so what belongs to it alone (its conversation, its agent threads) has to be
 * found from anywhere. HOME is read on each call, ahead of Bun's `homedir()`,
 * which caches it at startup, so tests can point it at a temp directory.
 */
export function prStoreDir(source: string): string {
  if (!isPrSource(source)) throw new Error(`not a PR source: ${source}`)
  return join(process.env.HOME || homedir(), ".riff", sourceToDir(source))
}
