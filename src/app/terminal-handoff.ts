/**
 * Handing the terminal to an editor and taking it back. OpenTUI's
 * `suspend()` is a transition that settles later, and `resume()` throws
 * while it is pending: an editor that fails at once (an `$EDITOR` not on
 * the PATH) has riff resume within the same tick, and the throw left the
 * renderer suspended for good, the screen blank and every key echoed to
 * the shell. `resume` here waits for the suspend, whatever it ended in.
 */

export interface SuspendableRenderer {
  suspend(): unknown
  resume(): unknown
}

export interface TerminalHandoff {
  /** Gives the terminal up; settles once it is the editor's. */
  suspend(): Promise<void>
  /** Takes it back once the suspend has settled, and draws. */
  resume(): Promise<void>
}

export function terminalHandoff(renderer: SuspendableRenderer, render: () => void = () => {}): TerminalHandoff {
  let suspending: Promise<void> = Promise.resolve()
  return {
    suspend() {
      suspending = (async () => {
        await renderer.suspend()
      })().catch(() => {})
      return suspending
    },
    async resume() {
      await suspending
      // Callers do not await this: a rejection here would be unhandled, and
      // a renderer that will not resume has nothing better to offer.
      await (async () => renderer.resume())().catch(() => {})
      render()
    },
  }
}
