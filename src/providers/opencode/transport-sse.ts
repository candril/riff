/**
 * Server-sent events as opencode's `/api/event` sends them: one JSON object
 * per `data:` frame, `:` heartbeats between them.
 */
export async function* sseFrames(body: AsyncIterable<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder()
  let buffer = ""
  let data: string[] = []

  function* flushLine(line: string): Generator<unknown> {
    if (line.endsWith("\r")) line = line.slice(0, -1)
    if (line === "") {
      if (data.length === 0) return
      const payload = data.join("\n")
      data = []
      try {
        yield JSON.parse(payload)
      } catch {
        // A frame that is not JSON carries nothing the tracker reads.
      }
      return
    }
    if (line.startsWith(":")) return
    const colon = line.indexOf(":")
    const field = colon < 0 ? line : line.slice(0, colon)
    if (field !== "data") return
    let value = colon < 0 ? "" : line.slice(colon + 1)
    if (value.startsWith(" ")) value = value.slice(1)
    data.push(value)
  }

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true })
    let newline = buffer.indexOf("\n")
    while (newline >= 0) {
      yield* flushLine(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf("\n")
    }
  }
  buffer += decoder.decode()
  if (buffer) yield* flushLine(buffer)
  yield* flushLine("")
}

/**
 * The stream's chunks, ending as soon as none arrives for `idleMs`: opencode
 * writes a `: heartbeat` every 15 seconds, so a silence longer than that is
 * a connection that died without closing (a sleep and wake, a half-open
 * socket) and would otherwise hang the reader forever. `stalled` is called
 * before it ends that way.
 */
export async function* untilIdle(body: ReadableStream<Uint8Array>, idleMs: number, stalled: () => void): AsyncGenerator<Uint8Array> {
  const reader = body.getReader()
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const idle = new Promise<"idle">((resolve) => {
        timer = setTimeout(() => resolve("idle"), idleMs)
      })
      const next = await Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer))
      if (next === "idle") {
        stalled()
        return
      }
      if (next.done) return
      yield next.value
    }
  } finally {
    reader.cancel().catch(() => {})
  }
}
