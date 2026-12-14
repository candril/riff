import { $ } from "bun"

/**
 * A command that exited non-zero, named with its stderr. Bun's own
 * ShellError says only "Failed with exit code 1", which left a failed
 * local diff on screen with nothing to act on.
 */
export class CommandError extends Error {
  constructor(
    readonly argv: string[],
    readonly exitCode: number,
    readonly stderr: string
  ) {
    super(commandFailure(argv, exitCode, stderr))
    this.name = "CommandError"
  }
}

export function commandFailure(argv: string[], exitCode: number, stderr: string): string {
  const detail = stderr.trim()
  const head = `\`${argv.join(" ")}\` exited with ${exitCode}`
  return detail ? `${head}: ${detail}` : head
}

/**
 * The command's stdout. Quiet, so stderr never lands on the TUI's screen;
 * it travels in the CommandError instead.
 */
export async function commandText(argv: string[]): Promise<string> {
  const result = await $`${argv}`.quiet().nothrow()
  if (result.exitCode !== 0) throw new CommandError(argv, result.exitCode, result.stderr.toString())
  return result.text()
}
