import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createEvolutionAdapter, type EvolutionAdapterConfig, type EvolutionPublishInput } from "../index.js";

function makeConfig(overrides: Partial<EvolutionAdapterConfig> = {}): EvolutionAdapterConfig {
  return {
    baseUrl: "https://evolution.example.com",
    apiKey: "test-api-key",
    instanceName: "default",
    ...overrides,
  };
}

function makeInput(overrides: Partial<EvolutionPublishInput> = {}): EvolutionPublishInput {
  return {
    to: "5491123456789",
    text: "Hola desde Evolution!",
    ...overrides,
  };
}

describe("EvolutionAdapterImpl", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("throws if config is incomplete", () => {
    expect(() =>
      createEvolutionAdapter({ baseUrl: "", apiKey: "", instanceName: "" } as EvolutionAdapterConfig),
    ).toThrow("EvolutionAdapter requiere baseUrl, apiKey e instanceName");
  });

  it("throws if destination number is invalid", async () => {
    const adapter = createEvolutionAdapter(makeConfig());
    await expect(adapter.publish(makeInput({ to: "123" }))).rejects.toThrow("Número destino inválido");
  });

  it("sends a text message successfully", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: { id: "msg_123" } }),
    });

    const adapter = createEvolutionAdapter(makeConfig());
    const result = await adapter.publish(makeInput());

    expect(result.messageId).toBe("msg_123");
    expect(result.status).toBe("sent");

    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected call");
    expect(call[0]).toContain("/message/sendText/default");
    expect(call[1].method).toBe("POST");
    const body = JSON.parse(call[1].body as string);
    expect(body.number).toBe("5491123456789");
    expect(body.text).toBe("Hola desde Evolution!");
    expect(call[1].headers.apikey).toBe("test-api-key");
  });

  it("sends an image with caption", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: { id: "msg_img_456" } }),
    });

    const adapter = createEvolutionAdapter(makeConfig());
    const imageBytes = new Uint8Array([0xff, 0xd8, 0xff]);
    const result = await adapter.publish(makeInput({
      media: {
        bytes: imageBytes,
        contentType: "image/jpeg",
        filename: "foto.jpg",
        caption: "Mi foto",
      },
    }));

    expect(result.messageId).toBe("msg_img_456");
    expect(result.status).toBe("sent");

    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected call");
    expect(call[0]).toContain("/message/sendMedia/default");
    const body = JSON.parse(call[1].body as string);
    expect(body.number).toBe("5491123456789");
    expect(body.mediatype).toBe("image");
    expect(body.caption).toBe("Mi foto");
    expect(body.fileName).toBe("foto.jpg");
    expect(body.media).toContain("data:image/jpeg;base64,");
  });

  it("sends a video with caption", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: { id: "msg_vid_789" } }),
    });

    const adapter = createEvolutionAdapter(makeConfig());
    const videoBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
    const result = await adapter.publish(makeInput({
      media: {
        bytes: videoBytes,
        contentType: "video/mp4",
        filename: "video.mp4",
        caption: "Mi video",
      },
    }));

    expect(result.messageId).toBe("msg_vid_789");
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected call");
    const body = JSON.parse(call[1].body as string);
    expect(body.mediatype).toBe("video");
  });

  it("sends a document", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ key: { id: "msg_doc_999" } }),
    });

    const adapter = createEvolutionAdapter(makeConfig());
    const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const result = await adapter.publish(makeInput({
      media: {
        bytes: pdfBytes,
        contentType: "application/pdf",
        filename: "documento.pdf",
      },
    }));

    expect(result.messageId).toBe("msg_doc_999");
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error("Expected call");
    const body = JSON.parse(call[1].body as string);
    expect(body.mediatype).toBe("document");
  });

  it("handles Evolution API error responses", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: () => Promise.resolve('{"error":"Invalid number"}'),
    });

    const adapter = createEvolutionAdapter(makeConfig());
    await expect(adapter.publish(makeInput())).rejects.toThrow("Evolution API request failed (400)");
  });

  it("handles network timeout", async () => {
    fetchMock.mockImplementation(() =>
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error("Aborted")), 100);
      }),
    );

    const adapter = createEvolutionAdapter(makeConfig({ timeoutMs: 50 }));
    await expect(adapter.publish(makeInput())).rejects.toThrow();
  });
});