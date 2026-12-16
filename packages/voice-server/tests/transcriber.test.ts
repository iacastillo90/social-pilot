import { describe, expect, it } from "vitest";

import { ChunkedTranscriber, cleanTranscript } from "../src/transcriber.js";

describe("ChunkedTranscriber", () => {
  it("keeps chunk order even if a later chunk finishes first", async () => {
    const delays = [30, 0];
    let i = 0;
    const t = new ChunkedTranscriber({
      signal: new AbortController().signal,
      minChunkBytes: 4,
      transcribe: async (pcm) => {
        await new Promise((r) => setTimeout(r, delays[i++] ?? 0));
        return `t${pcm.length}`;
      },
    });
    t.append(Buffer.alloc(4));
    expect(t.cut()).toBe(true);
    t.append(Buffer.alloc(2));
    expect(t.cut()).toBe(false); // trozo muy corto: se junta con el siguiente
    t.append(Buffer.alloc(6));
    expect(await t.finish()).toEqual({ text: "t4 t8", chunks: 2 });
  });

  it("drops a silent tail and reports transcription errors", async () => {
    const t = new ChunkedTranscriber({
      signal: new AbortController().signal,
      minChunkBytes: 0,
      transcribe: async () => {
        throw new Error("whisper caído");
      },
    });
    t.append(Buffer.alloc(10));
    t.dropSegment();
    expect(await t.finish()).toEqual({ text: "", chunks: 0 });
    t.append(Buffer.alloc(10));
    await expect(t.finish()).rejects.toThrow(/whisper caído/);
  });

  it("cleans whisper noise markers", () => {
    expect(cleanTranscript(" [BLANK_AUDIO] ")).toBe("");
    expect(cleanTranscript("(música) hola *risas* che")).toBe("hola che");
  });
});
