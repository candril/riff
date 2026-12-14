import { expect, test } from "bun:test"
import { sseFrames } from "./transport-sse"

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

async function collect(chunks: string[]): Promise<unknown[]> {
  const frames: unknown[] = []
  for await (const frame of sseFrames(streamOf(chunks))) frames.push(frame)
  return frames
}

test("parses data frames split across chunks, skipping heartbeats", async () => {
  expect(
    await collect(['data: {"type":"a"}\n\n: heartbeat\n\nda', 'ta: {"type":', '"b"}\r\n\r\n', 'data: {"type":"c"}'])
  ).toEqual([{ type: "a" }, { type: "b" }, { type: "c" }])
})

test("joins multi-line data, ignores other fields and frames that are not JSON", async () => {
  expect(await collect(['event: x\nid: 1\ndata: {"type":\ndata: "d"}\n\n', "data: nope\n\n"])).toEqual([{ type: "d" }])
})
