import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectorHub, ConversationRepository, type ChatRequest, type ChatResult, type ChatStreamEvent, type LlmClient } from "@social-pilot/assistant";
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  createLogger,
  createPlanner,
  FileQuotaStore,
} from "@social-pilot/core";

import { VoiceBackend, type McpConnection, type VoiceBackendEvent } from "../src/index.js";

function scriptedLlm(responses: Array<Partial<ChatResult>>): Pick<LlmClient, "chat" | "stream"> {
  const queue = [...responses];
  const next = (request: ChatRequest): ChatResult => {
    request.signal?.throwIfAborted();
    const response = queue.shift();
    if (!response) throw new Error("sin más respuestas");
    return { content: "", toolCalls: [], model: "fake", ...response };
  };
  return {
    chat: async (request) => next(request),
    stream: async function* (request): AsyncGenerator<ChatStreamEvent> {
      const result = next(request);
      for (const word of result.content.split(/(?<= )/)) if (word) yield { type: "text", delta: word };
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
    },
  };
}

describe("VoiceBackend", () => {
  let dir: string;
  let lines: string[];

  const fakeMcp = (): McpConnection & { connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> } => ({
    connect: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    listTools: vi.fn(async () => [
      { name: "tasks_list", description: "Tareas", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } },
      { name: "tasks_delete", description: "Borra", inputSchema: { type: "object" }, annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false } },
    ]),
    callTool: vi.fn(async () => '{"tasks":[]}'),
  });
  const stt = () => ({
    transcribeBuffer: vi.fn(async (pcm: Buffer) => ({ text: pcm.length ? "hola" : "", language: "es", confidence: 1, isFinal: true })),
    cleanup: vi.fn(async () => undefined),
  });
  const tts = () => ({
    speak: vi.fn(async (text: string) => ({ sampleRate: 22050, bytes: text.length * 2, duration: 0.1 })),
    cleanup: vi.fn(async () => undefined),
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-backend-"));
    lines = [];
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  function build(llm: Pick<LlmClient, "chat" | "stream">, overrides: { mcp?: McpConnection; connectors?: ConnectorHub | null } = {}) {
    const mcp = overrides.mcp ?? fakeMcp();
    const deps = {
      connectors: overrides.connectors === undefined ? null : overrides.connectors,
      llm: llm as LlmClient,
      mcp,
      stt: stt(),
      tts: tts(),
      repository: new ConversationRepository({ storageDir: dir }),
      planner: createPlanner({ storageDir: dir, timeZone: "America/Santiago" }),
      timeZone: "America/Santiago",
      storageDir: dir,
      logger: createLogger({ service: "test", level: "debug", write: (line) => lines.push(line) }),
    };
    const backend = new VoiceBackend({}, deps);
    const events: VoiceBackendEvent[] = [];
    backend.onEvent((event) => events.push(event));
    return { backend, deps, mcp, events };
  }

  it("offers the connector tools and leaves their writes in the approval queue", async () => {
    const store = createConnectorStore({ storageDir: dir });
    await store.create({ id: "cal", name: "Calendario", url: "https://cal.example.com/mcp" });
    const remoteCall = vi.fn(async () => ({ text: "no debería llamarse", isError: false }));
    const service = new ActionService({ approvalsStore: createApprovalsStore(dir), auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") });
    const hub = new ConnectorHub({
      store,
      credentials: createCredentialsStore(dir, undefined),
      queue: (input) => service.queueConnectorCall(input),
      connect: async () => ({
        listTools: async () => [{ name: "create_event", description: "Crea un evento", inputSchema: { type: "object" } }],
        callTool: remoteCall,
        close: async () => undefined,
      }),
    });
    const llm = scriptedLlm([
      { toolCalls: [{ id: "c1", name: "cal__create_event", arguments: { title: "Dentista" } }] },
      { content: "Lo dejé en la cola para que lo apruebes." },
    ]);
    const { backend } = build(llm, { connectors: hub });
    await backend.initialize();
    expect(await backend.respond("agenda el dentista", { conversationId: "voz-conversacion-1" })).toBe("Lo dejé en la cola para que lo apruebes.");
    expect(remoteCall).not.toHaveBeenCalled();
    const pending = await createApprovalsStore(dir).list("pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ type: "connector_call", payload: { connector: "cal", tool: "create_event", args: { title: "Dentista" } } });
    await backend.shutdown();
  });

  it("passes the connected device's tools to that turn only", async () => {
    const llm = scriptedLlm([
      { toolCalls: [{ id: "d1", name: "device_set_volume", arguments: { level: 40 } }] },
      { content: "Listo, volumen al 40." },
    ]);
    const { backend, mcp } = build(llm);
    await backend.initialize();
    const device = {
      listTools: vi.fn(async () => [
        { name: "device_set_volume", description: "Volumen", inputSchema: { type: "object" }, annotations: { destructiveHint: false, openWorldHint: false } },
      ]),
      callTool: vi.fn(async () => '{"volume":40}'),
    };
    expect(await backend.respond("bajá el volumen", { conversationId: "voz-conversacion-3", tools: device })).toBe("Listo, volumen al 40.");
    expect(device.callTool).toHaveBeenCalledWith("device_set_volume", { level: 40 }, expect.anything());
    expect(mcp.callTool).not.toHaveBeenCalled();
    await backend.shutdown();
  });

  it("refuses to work before initialize and connects once", async () => {
    const { backend, mcp } = build(scriptedLlm([]));
    await expect(backend.transcribeAudio(Buffer.alloc(320))).rejects.toThrow(/no está inicializado/);
    await expect(backend.respond("hola", { conversationId: "voz-conversacion-1" })).rejects.toThrow(/no está inicializado/);
    await expect(backend.synthesize("hola")).rejects.toThrow(/no está inicializado/);

    await backend.initialize();
    await backend.initialize();
    expect(mcp.connect).toHaveBeenCalledTimes(1);
    expect(lines.map((line) => JSON.parse(line) as { msg: string }).map((entry) => entry.msg)).toContain("Backend de voz listo");
  });

  it("transcribes and synthesizes through the engines and emits events", async () => {
    const { backend, deps, events } = build(scriptedLlm([]));
    await backend.initialize();

    const heard = await backend.transcribeAudio(Buffer.alloc(3200), 16000);
    expect(heard.text).toBe("hola");
    expect(deps.stt.transcribeBuffer).toHaveBeenCalledWith(expect.any(Buffer), 16000, undefined);

    const spoken = await backend.synthesize("buen día");
    expect(spoken.bytes).toBe(16);
    expect(events.map((e) => e.type)).toEqual(["stt_result", "tts_started", "tts_finished"]);
  });

  it("runs a voice turn with tools, streams text and keeps the conversation", async () => {
    const llm = scriptedLlm([
      { toolCalls: [{ id: "c1", name: "tasks_list", arguments: {} }] },
      { content: "No tenés tareas." },
      { content: "De nada." },
    ]);
    const { backend, mcp, events } = build(llm);
    await backend.initialize();

    const deltas: string[] = [];
    const turnEvents: string[] = [];
    const reply = await backend.respond("¿qué tengo?", {
      conversationId: "voz-conversacion-1",
      onText: (delta) => deltas.push(delta),
      onEvent: (event) => turnEvents.push(event.type),
    });
    expect(reply).toBe("No tenés tareas.");
    expect(deltas.join("")).toBe("No tenés tareas.");
    expect(mcp.callTool).toHaveBeenCalledWith("tasks_list", {}, expect.anything());
    expect(turnEvents).toEqual(expect.arrayContaining(["tool_call", "tool_result", "text"]));
    expect(events.map((e) => e.type)).toEqual(["tool_call", "tool_result", "llm_response"]);

    await expect(backend.respond("gracias", { conversationId: "voz-conversacion-1" })).resolves.toBe("De nada.");
  });

  it("asks before deleting and runs it only on an explicit yes", async () => {
    const llm = scriptedLlm([
      { toolCalls: [{ id: "c1", name: "tasks_delete", arguments: { id: "t1" } }] },
      { content: "¿Borro la tarea?" },
      { content: "Listo, borrada." },
    ]);
    const { backend, mcp, events } = build(llm);
    await backend.initialize();

    await backend.respond("borrá la tarea", { conversationId: "voz-conversacion-2" });
    expect(mcp.callTool).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: "confirmation_required", tool: "tasks_delete", args: { id: "t1" } });

    await expect(backend.respond("", { conversationId: "voz-conversacion-2", confirmation: "approve" })).resolves.toBe("Listo, borrada.");
    expect(mcp.callTool).toHaveBeenCalledWith("tasks_delete", { id: "t1" }, expect.anything());
  });

  it("reports tool errors as events and keeps the turn alive", async () => {
    const mcp = fakeMcp();
    mcp.callTool = vi.fn(async () => {
      throw new Error("MCP caído");
    });
    const llm = scriptedLlm([{ toolCalls: [{ id: "c1", name: "tasks_list", arguments: {} }] }, { content: "No pude leerlas." }]);
    const { backend, events } = build(llm, { mcp });
    await backend.initialize();

    await expect(backend.respond("¿tareas?", { conversationId: "voz-conversacion-3" })).resolves.toBe("No pude leerlas.");
    expect(events).toContainEqual({ type: "error", message: "Error en herramienta tasks_list: MCP caído" });
  });

  it("survives a listener that throws and shuts everything down", async () => {
    const { backend, deps, mcp } = build(scriptedLlm([]));
    await backend.initialize();
    const off = backend.onEvent(() => {
      throw new Error("oyente roto");
    });
    await backend.synthesize("hola");
    off();
    expect(lines.some((line) => line.includes("oyente roto"))).toBe(true);

    backend.endConversation("voz-conversacion-1");
    await backend.shutdown();
    expect(deps.stt.cleanup).toHaveBeenCalled();
    expect(deps.tts.cleanup).toHaveBeenCalled();
    expect(mcp.disconnect).toHaveBeenCalled();
    await expect(backend.synthesize("hola")).rejects.toThrow(/no está inicializado/);
    expect(backend.getConfig().audio.sampleRate).toBe(16000);
  });

  it("con TTS kokoro arma Kokoro y deja el error a la vista si falta el modelo", async () => {
    const { deps } = build(scriptedLlm([]));
    const { tts: _unused, ...withoutTts } = deps;
    void _unused;
    const backend = new VoiceBackend({ tts: { engine: "kokoro", voice: "ef_dora", modelDir: path.join(dir, "sin-modelo") } }, withoutTts);
    await backend.initialize();
    // No hay voz simulada: la síntesis falla diciendo qué falta.
    await expect(backend.synthesize("Hola.")).rejects.toThrow(/No se encontró la carpeta del modelo Kokoro/);
    await backend.shutdown();
  });
});
