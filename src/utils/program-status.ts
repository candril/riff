/**
 * Program status reporting (OSC 7501) for Rex.
 *
 * Rex picks a tab's brand icon from the `app` a program reports. It ships no
 * riff icon, so riff borrows jj's.
 *
 * Written straight to fd 1 with writeSync: the clear runs from an "exit"
 * handler, where an async stdout write would be lost.
 */

import { writeSync } from "fs"

const APP = "jj"

function report(pairs: string): void {
  try {
    writeSync(1, `\x1b]7501;${pairs}\x1b\\`)
  } catch {
    // A closed stdout must not turn a clean quit into a crash.
  }
}

/**
 * Report riff as idle and clear the record on every way out. A no-op outside
 * Rex or when stdout is not a terminal, so piped output stays clean.
 */
export function reportProgramStatus(): void {
  if (!process.env.REX_BLOCK || !process.stdout.isTTY) return

  report(`state=idle:app=${APP}`)

  let cleared = false
  const clear = () => {
    if (cleared) return
    cleared = true
    report(`state=clear:app=${APP}`)
  }
  // Uncaught errors and process.exit() both end in "exit"; an unhandled signal
  // does not, so the signals get their own hook.
  process.on("exit", clear)
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    const onSignal = () => {
      clear()
      // Listening for a signal cancels its default termination. When nothing
      // else (the renderer) handles it, re-raise it so the process still dies.
      if (process.listenerCount(signal) === 1) {
        process.removeListener(signal, onSignal)
        process.kill(process.pid, signal)
      }
    }
    process.on(signal, onSignal)
  }
}
