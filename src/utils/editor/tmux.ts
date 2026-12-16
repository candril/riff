import { editorCommand, editorWords } from "./spawn"

/**
 * Open a command in a new tmux pane beside riff, leaving riff running.
 *
 * A pane rather than a window: the diff riff is showing is the reason you
 * opened the editor, and a window would hide it (spec 075).
 */
export async function openInTmuxPane(
  argv: string[],
  opts: { cwd?: string; removeWhenClosed?: string[] } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const cleanup = opts.removeWhenClosed ?? []
  const command = cleanup.length > 0
    ? [
        "sh",
        "-c",
        `${argv.map(shellQuote).join(" ")}; rm -f ${cleanup.map(shellQuote).join(" ")}`,
      ]
    : argv

  const args = ["tmux", "split-window", "-h", ...(opts.cwd ? ["-c", opts.cwd] : []), ...command]

  try {
    const proc = Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
    const exitCode = await proc.exited
    if (exitCode === 0) return { ok: true }
    const stderr = (await new Response(proc.stderr).text()).trim()
    return { ok: false, error: stderr || `tmux exited with ${exitCode}` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** riff can only hand a file to tmux when it is itself running inside one. */
export function insideTmux(): boolean {
  return Boolean(process.env.TMUX)
}

/**
 * Open a file in $EDITOR in a new tmux window, leaving riff running in the
 * current one.
 *
 * `tmux new-window` returns as soon as the window exists, so nothing here
 * waits for the editor: the point is to keep both alive side by side. A
 * temp file therefore cannot be cleaned up by riff — the wrapper shell in
 * the new window removes it once the editor exits.
 *
 * @param path - File to open; absolute, or relative to `cwd`
 * @param lineNumber - Optional line to jump to
 * @param opts.cwd - Working directory for the new window
 * @param opts.removeWhenClosed - Delete `path` after the editor exits
 */
export async function openInTmuxWindow(
  path: string,
  lineNumber?: number,
  opts: { cwd?: string; removeWhenClosed?: boolean } = {},
): Promise<{ ok: true } | { ok: false; error: string }> {
  const editor = editorCommand()
  const editorArgs = lineNumber && lineNumber > 0
    ? [...editorWords(editor), `+${lineNumber}`, path]
    : [...editorWords(editor), path]

  const command = opts.removeWhenClosed
    ? ["sh", "-c", `${editorArgs.map(shellQuote).join(" ")}; rm -f ${shellQuote(path)}`]
    : editorArgs

  const args = ["tmux", "new-window", ...(opts.cwd ? ["-c", opts.cwd] : []), ...command]

  try {
    // `tmux new-window` exits as soon as the window is created, so awaiting
    // it reports a real failure (no server, bad cwd) without waiting on the
    // editor session itself.
    const proc = Bun.spawn(args, { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
    const exitCode = await proc.exited
    if (exitCode === 0) return { ok: true }
    const stderr = (await new Response(proc.stderr).text()).trim()
    return { ok: false, error: stderr || `tmux exited with ${exitCode}` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export interface TmuxRunner {
  /** Runs tmux with `args` and resolves with its exit code and stderr; never throws. */
  run: (args: string[]) => Promise<{ code: number; stderr: string }>
  channel: () => string
}

const liveTmux: TmuxRunner = {
  async run(args) {
    try {
      const proc = Bun.spawn(["tmux", ...args], { stdin: "ignore", stdout: "ignore", stderr: "pipe" })
      const code = await proc.exited
      return { code, stderr: (await new Response(proc.stderr).text()).trim() }
    } catch (err) {
      return { code: 127, stderr: err instanceof Error ? err.message : String(err) }
    }
  },
  channel: () => `riff-edit-${crypto.randomUUID()}`,
}

/**
 * `openInTmuxWindow` that also says when the window is gone: the wrapper
 * shell signals a `tmux wait-for` channel on exit, which is when the editor
 * quit or the window was killed (the HUP trap turns that into an exit), and
 * `closed` resolves then.
 */
export async function openInTmuxWindowUntilClosed(
  path: string,
  lineNumber: number | undefined,
  opts: { cwd?: string } = {},
  tmux: TmuxRunner = liveTmux,
): Promise<{ ok: true; closed: Promise<void> } | { ok: false; error: string }> {
  const editor = editorCommand()
  const editorArgs = lineNumber && lineNumber > 0 ? [...editorWords(editor), `+${lineNumber}`, path] : [...editorWords(editor), path]
  const channel = tmux.channel()
  const signal = `tmux wait-for -S ${shellQuote(channel)}`
  const script = `trap ${shellQuote(signal)} EXIT; trap 'exit 129' HUP TERM INT; ${editorArgs.map(shellQuote).join(" ")}`

  // Waiting first: a signal sent before anyone waits would be remembered, but only once.
  const closed = tmux.run(["wait-for", channel]).then(({ code, stderr }) => {
    if (code !== 0) throw new Error(stderr || `tmux wait-for exited with ${code}`)
  })
  const opened = await tmux.run(["new-window", ...(opts.cwd ? ["-c", opts.cwd] : []), "sh", "-c", script])
  if (opened.code !== 0) {
    // Nothing will ever signal the channel: release the waiter.
    await tmux.run(["wait-for", "-S", channel])
    await closed.catch(() => {})
    return { ok: false, error: opened.stderr || `tmux exited with ${opened.code}` }
  }
  return { ok: true, closed }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}
