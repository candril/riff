import { mkdirSync, watch, type FSWatcher } from "fs"
import { readdir, stat } from "fs/promises"
import { join } from "path"
import { agentThreadsDir, fileSignature, isOwnWrite } from "./agent-threads"

export interface WatchAgentThreadsOptions {
  /** Whether an agent thread is open or working; the poll only scans while it says so. */
  active?: () => boolean
  debounceMs?: number
  pollMs?: number
  /** Off in tests that need the poll alone to find a change. */
  fsWatch?: boolean
}

export type StopWatching = (() => void) & {
  /** Settles once the first scan is the baseline; changes before it are not reported. */
  ready: Promise<void>
}

/** path → `mtimeMs:size` of every message and thread.md, dotfiles (temp writes) left out. */
type Fingerprint = Map<string, string>

async function scan(root: string): Promise<Fingerprint> {
  const fingerprint: Fingerprint = new Map()
  const ids = await readdir(root, { withFileTypes: true }).catch(() => [])
  await Promise.all(
    ids
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(async (entry) => {
        const dir = join(root, entry.name)
        const files = await readdir(dir).catch(() => [] as string[])
        await Promise.all(
          files
            .filter((file) => file.endsWith(".md") && !file.startsWith("."))
            .map(async (file) => {
              const path = join(dir, file)
              const stats = await stat(path).catch(() => null)
              if (stats?.isFile()) fingerprint.set(path, fileSignature(stats))
            })
        )
      })
  )
  return fingerprint
}

const threadIdOf = (root: string, path: string) => path.slice(root.length + 1).split("/")[0]!

/** Threads with a change riff did not write itself: added, changed or removed files. */
function externalChanges(root: string, before: Fingerprint, after: Fingerprint): string[] {
  const ids = new Set<string>()
  for (const [path, signature] of after) {
    if (before.get(path) !== signature && !isOwnWrite(path, signature)) ids.add(threadIdOf(root, path))
  }
  for (const path of before.keys()) {
    if (!after.has(path)) ids.add(threadIdOf(root, path))
  }
  return [...ids].sort()
}

/**
 * Calls `onChange` with the ids of the threads another process changed in
 * the PR's agent-threads directory: once per change, however many events
 * fs.watch sends for it, and never for riff's own writes through
 * agent-threads.ts. fs.watch can drop events (a directory created after the
 * watch, an editor's rename dance), so while `active()` holds a poll compares
 * file mtimes every `pollMs` as a backstop.
 */
export function watchAgentThreads(
  source: string,
  onChange: (threadIds: string[]) => void,
  opts: WatchAgentThreadsOptions = {}
): StopWatching {
  const { active = () => false, debounceMs = 150, pollMs = 5000, fsWatch = true } = opts
  const root = agentThreadsDir(source)
  let stopped = false
  let baseline: Fingerprint = new Map()
  let scanning = false
  let rescan = false
  let debounce: ReturnType<typeof setTimeout> | null = null

  async function check(): Promise<void> {
    if (stopped) return
    if (scanning) {
      rescan = true
      return
    }
    scanning = true
    try {
      do {
        rescan = false
        const next = await scan(root)
        if (stopped) return
        const changed = externalChanges(root, baseline, next)
        baseline = next
        if (changed.length > 0) onChange(changed)
      } while (rescan && !stopped)
    } finally {
      scanning = false
    }
  }

  const ready = scan(root).then((first) => {
    baseline = first
  })

  let watcher: FSWatcher | null = null
  if (fsWatch) {
    try {
      mkdirSync(root, { recursive: true })
      watcher = watch(root, { recursive: true }, () => {
        if (debounce) clearTimeout(debounce)
        debounce = setTimeout(() => {
          debounce = null
          void ready.then(check)
        }, debounceMs)
      })
      watcher.on("error", () => {})
    } catch {
      watcher = null
    }
  }

  const poll = setInterval(() => {
    if (active()) void ready.then(check)
  }, pollMs)

  const stop = () => {
    stopped = true
    clearInterval(poll)
    if (debounce) clearTimeout(debounce)
    watcher?.close()
  }
  return Object.assign(stop, { ready })
}
