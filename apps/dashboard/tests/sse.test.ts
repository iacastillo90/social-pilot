import { describe, expect, it } from "vitest";

import { createSseParser, readSseStream, type SseEvent } from "../src/sse";

function parse(chunks: string[]): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((e) => events.push(e));
  for (const chunk of chunks) parser.push(chunk);
  parser.end();
  return events;
}

describe("createSseParser", () => {
  it("reads named events and ignores comments", () => {
    expect(parse([": keep-alive\n\nevent: text\ndata: {\"delta\":\"Hola\"}\n\n"])).toEqual([
      { event: "text", data: '{"delta":"Hola"}' },
    ]);
  });

  it("joins events split across chunks, including a split \\r\\n", () => {
    const events = parse(["event: te", "xt\r", "\ndata: {\"delta\":", "\"a\"}\r\n\r", "\nevent: done\ndata: {}\n\n"]);
    expect(events).toEqual([
      { event: "text", data: '{"delta":"a"}' },
      { event: "done", data: "{}" },
    ]);
  });

  it("joins multi-line data and defaults the event name", () => {
    expect(parse(["data: uno\ndata: dos\n\n"])).toEqual([{ event: "message", data: "uno\ndos" }]);
  });

  it("flushes a last event without a trailing blank line", () => {
    expect(parse(["event: error\ndata: {\"message\":\"x\"}"])).toEqual([{ event: "error", data: '{"message":"x"}' }]);
  });
});

describe("readSseStream", () => {
  it("decodes UTF-8 split across bytes", async () => {
    const bytes = new TextEncoder().encode("event: text\ndata: canción\n\n");
    const cut = bytes.indexOf(0xc3) + 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    const events: SseEvent[] = [];
    await readSseStream(body, (e) => events.push(e));
    expect(events).toEqual([{ event: "text", data: "canción" }]);
  });
});
