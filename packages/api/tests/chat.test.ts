/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeAdapter } from "@social-pilot/adapters";
import {
  ConversationRepository,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
  type LlmClient,
  type ToolCall,
} from "@social-pilot/assistant";
import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore } from "@social-pilot/core";

import { createApiServer } from "@social-pilot/api";

/** LLM falso: responde en orden y guarda lo que recibió. Nunca sale a internet. */
function scriptedLlm(steps: Array<(request: ChatRequest) => Partial<ChatResult>>): LlmClient & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const next = (request: ChatRequest): ChatResult => {
    requests.push(request);
    const step = steps.shift();
    if (!step) throw new Error("sin más respuestas");
    return { content: "", toolCalls: [], model: "fake", ...step(request) };
  };
  return {
    requests,
    complete: async () => {
      throw new Error("no se usa");
    },
    chat: async (request) => next(request),
    stream: async function* (request): AsyncGenerator<ChatStreamEvent> {
      const result = next(request);
      if (result.content) yield { type: "text", delta: result.content };
      yield { type: "done", result };
    },
  };
}

const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${name}_${Math.random()}`, name, arguments: args });

type SseEvent = { event: string; data: any };

async function readEvents(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("event:"))
    .map((block) => {
      const [eventLine, dataLine] = block.split("\n");
      return { event: eventLine!.slice(7), data: JSON.parse(dataLine!.slice(6)) };
    });
}

describe("chat API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let adapter: FakeAdapter;

  async function start(llm: LlmClient) {
    adapter = new FakeAdapter();
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      publisher: adapter,
      llm,
      conversations: new ConversationRepository({ storageDir: dir }),
      timeZone: "America/Santiago",
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const chat = (body: unknown) =>
    fetch(`${base}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (url: string, body: unknown = {}) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "chat-api-"));
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("passes the photo to the model and never writes it to disk", async () => {
    const llm = scriptedLlm([() => ({ content: "Una taza azul." })]);
    await start(llm);
    // Más grande que el tope de los demás pedidos JSON (64 KB).
    const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200 * 1024, 7)]).toString("base64");

    const events = await readEvents(await chat({ message: "¿Qué es esto?", photo }));
    expect(events.at(-1)).toMatchObject({ event: "done", data: { text: "Una taza azul." } });
    expect(llm.requests[0]?.messages.at(-1)).toMatchObject({ role: "user", images: [{ mime: "image/jpeg", data: photo }] });

    const view = (await (await fetch(`${base}/conversations/${events[0]?.data.id}`)).json()) as any;
    expect(view.messages[0]).toEqual({ role: "user", content: "¿Qué es esto?", photo: true });
    for (const file of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (file.isFile()) expect(await fs.readFile(path.join(file.parentPath, file.name), "utf8")).not.toContain(photo.slice(0, 200));
    }
  });

  it("rejects photos that are not a JPEG, are too big or come with a confirmation", async () => {
    const llm = scriptedLlm([]);
    await start(llm);
    const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size)]).toString("base64");
    expect((await chat({ message: "hola", photo: Buffer.from("<svg/>").toString("base64") })).status).toBe(400);
    expect((await chat({ message: "hola", photo: "no es base64" })).status).toBe(400);
    expect((await chat({ message: "hola", photo: jpeg(1024 * 1024 + 10) })).status).toBe(400);
    expect((await chat({ message: "sí", confirmation: "approve", photo: jpeg(10) })).status).toBe(400);
    expect(llm.requests).toHaveLength(0);
  });

  it("streams a turn that drafts a post with the real MCP tools, and the post waits for human approval", async () => {
    const llm = scriptedLlm([
      () => ({ toolCalls: [call("linkedin_draft_post", { text: "Hola red", visibility: "PUBLIC" })] }),
      () => ({ content: "Dejé el borrador en la cola para que lo apruebes." }),
    ]);
    await start(llm);

    const res = await chat({ message: "Armame un post que diga hola" });
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const events = await readEvents(res);

    expect(events.map((e) => e.event)).toEqual(["conversation", "tool_call", "tool_result", "text", "done"]);
    expect(events[1]?.data).toMatchObject({ tool: "linkedin_draft_post" });
    expect(events.at(-1)?.data.text).toBe("Dejé el borrador en la cola para que lo apruebes.");
    // El modelo vio las herramientas del MCP con sus esquemas.
    expect(llm.requests[0]?.tools?.map((t) => t.name)).toContain("linkedin_list_pending_actions");

    const actions = (await (await fetch(`${base}/actions`)).json()) as any;
    expect(actions.actions).toHaveLength(1);
    const actionId = actions.actions[0].id as string;
    expect(adapter.calls).toEqual([]);

    const id = events[0]?.data.id as string;
    const list = (await (await fetch(`${base}/conversations`)).json()) as any;
    expect(list.conversations).toMatchObject([{ id, channel: "chat", title: "Armame un post que diga hola" }]);
    const view = (await (await fetch(`${base}/conversations/${id}`)).json()) as any;
    expect(view.messages).toEqual([
      { role: "user", content: "Armame un post que diga hola" },
      {
        role: "assistant",
        content: "Dejé el borrador en la cola para que lo apruebes.",
        tools: [expect.objectContaining({ name: "linkedin_draft_post", status: "ok", actionId })],
      },
    ]);
  });

  it("deja listo un mensaje de WhatsApp y el historial apunta a ese borrador", async () => {
    await start(
      scriptedLlm([
        () => ({ toolCalls: [call("whatsapp_prepare_message", { to: "56912345678", contactName: "Juan", text: "Llego tarde" })] }),
        () => ({ content: "Listo, ábrelo y presiona enviar." }),
      ]),
    );
    const events = await readEvents(await chat({ message: "escríbele a Juan que llego tarde" }));
    const { drafts } = (await (await fetch(`${base}/drafts?kind=whatsapp_link`)).json()) as any;
    expect(drafts).toHaveLength(1);
    const view = (await (await fetch(`${base}/conversations/${events[0]?.data.id as string}`)).json()) as any;
    expect(view.messages[1].tools).toEqual([expect.objectContaining({ name: "whatsapp_prepare_message", status: "ok", draftId: drafts[0].id })]);
    expect(((await (await fetch(`${base}/actions`)).json()) as any).actions).toEqual([]);
  });

  it("only publishes an approved post after the user's explicit yes", async () => {
    let actionId = "";
    const llm = scriptedLlm([
      () => ({ toolCalls: [call("linkedin_execute_approved", { actionId })] }),
      () => ({ content: "¿Lo publico ahora?" }),
      () => ({ content: "Publicado." }),
    ]);
    await start(llm);

    const created = (await (await post(`${base}/posts`, { text: "Post aprobado", visibility: "PUBLIC" })).json()) as any;
    actionId = created.id;
    expect((await post(`${base}/actions/${actionId}/approve`, { payloadHash: created.payloadHash, reviewer: "ivan" })).status).toBe(200);

    const first = await readEvents(await chat({ message: "publicá lo aprobado" }));
    const conversationId = first[0]?.data.id as string;
    expect(first.map((e) => e.event)).toContain("confirmation_required");
    expect(adapter.calls).toEqual([]);
    const pending = (await (await fetch(`${base}/conversations/${conversationId}`)).json()) as any;
    expect(pending.pendingConfirmation).toMatchObject({ tool: "linkedin_execute_approved", args: { actionId } });

    const second = await readEvents(await chat({ conversationId, message: "", confirmation: "approve" }));
    expect(second.map((e) => e.event)).toEqual(["conversation", "confirmation_resolved", "tool_call", "tool_result", "text", "done"]);
    expect(adapter.calls).toHaveLength(1);
  });

  it("validates requests and reports unknown conversations", async () => {
    await start(scriptedLlm([]));
    expect((await chat({ message: "" })).status).toBe(400);
    expect((await chat({ message: "x".repeat(8001) })).status).toBe(400);
    expect((await chat({ message: "hola", conversationId: "../etc" })).status).toBe(400);
    expect((await chat({ message: "hola", conversationId: "no-existe-123" })).status).toBe(404);
    expect((await fetch(`${base}/conversations/no-existe-123`)).status).toBe(404);
    expect((await fetch(`${base}/conversations?channel=sms`)).status).toBe(400);
  });

  it("sends an error event and saves nothing when the turn fails", async () => {
    await start(scriptedLlm([]));
    const events = await readEvents(await chat({ message: "hola" }));
    expect(events.map((e) => e.event)).toEqual(["conversation", "error"]);
    expect(((await (await fetch(`${base}/conversations`)).json()) as any).conversations).toEqual([]);
  });

  it("deletes a conversation and lists the assistant tools with their policy", async () => {
    await start(scriptedLlm([() => ({ content: "Hola." })]));
    const events = await readEvents(await chat({ message: "hola" }));
    const id = events[0]?.data.id as string;
    expect((await fetch(`${base}/conversations/${id}`, { method: "DELETE" })).status).toBe(200);
    expect((await fetch(`${base}/conversations/${id}`)).status).toBe(404);

    const tools = ((await (await fetch(`${base}/assistant/tools`)).json()) as any).tools as Array<{ name: string; decision: string }>;
    expect(tools.find((t) => t.name === "linkedin_execute_approved")?.decision).toBe("confirm");
    expect(tools.find((t) => t.name === "linkedin_get_quota_status")?.decision).toBe("allow");
  });

  it("answers 501 when the chat is not configured", async () => {
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/conversations`;
    expect((await fetch(url)).status).toBe(501);
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  });
});
