import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationRecord, RespondInput } from "@social-pilot/assistant";
import { ActionService, createApprovalsStore, createAuditLog, FileQuotaStore } from "@social-pilot/core";

import { createTelegramAccessStore, createTelegramBot, normalizePairingCode, splitForTelegram } from "@social-pilot/api";

type Call = { method: string; body: Record<string, unknown> };

/** Bot API falsa: nunca sale a internet. */
function fakeTelegram() {
  const calls: Call[] = [];
  const updates: unknown[] = [];
  let nextMessage = 100;
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const method = String(input).split("/").pop() ?? "";
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ method, body });
    const reply = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    if (method === "sendMessage") return reply({ message_id: nextMessage++ });
    if (method === "getUpdates") return reply(updates.splice(0).filter((u) => (u as { update_id: number }).update_id >= Number(body.offset)));
    return reply(true);
  }) as typeof fetch;
  const sent = () => calls.filter((c) => c.method === "sendMessage");
  return { fn, calls, updates, sent };
}

const say = (updateId: number, text: string, from = 42, chatType = "private", chat = from) => ({
  update_id: updateId,
  message: { message_id: updateId, from: { id: from, first_name: "Iván", username: "ivan" }, chat: { id: chat, type: chatType }, text },
});

describe("conversación por Telegram", () => {
  let dir: string;
  let telegram: ReturnType<typeof fakeTelegram>;
  let access: ReturnType<typeof createTelegramAccessStore>;
  let records: Map<string, ConversationRecord>;
  let respond: ReturnType<typeof vi.fn<(input: RespondInput) => Promise<{ conversationId: string; text: string; conversation: never }>>>;
  let ready: boolean;

  function bot(allowedUserIds: string[] = ["42"]) {
    const approvalsStore = createApprovalsStore(dir);
    const service = new ActionService({ approvalsStore, auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") });
    return createTelegramBot({
      config: { token: "123:abc", allowedChatIds: [], allowedUserIds },
      approvalsStore,
      service,
      executor: { settle: () => Promise.reject(new Error("sin uso")) },
      storageDir: dir,
      fetchFn: telegram.fn,
      baseUrl: "https://telegram.test",
      log: () => undefined,
      chat: {
        assistant: { respond: respond as never },
        conversations: { get: async (id: string) => records.get(id) ?? null },
        access,
        ready: async () => ready,
      },
    });
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-chat-"));
    telegram = fakeTelegram();
    access = createTelegramAccessStore({ storageDir: dir });
    records = new Map();
    ready = true;
    respond = vi.fn(async (input: RespondInput) => ({ conversationId: input.conversationId ?? "x", text: `Eco: ${input.text}`, conversation: undefined as never }));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("conversa con un usuario permitido en privado y mantiene la conversación", async () => {
    const b = bot();
    telegram.updates.push(say(1, "Anotá comprar pan"), say(2, "Y leche"));
    expect(await b.pollOnce()).toEqual(["queued", "queued"]);
    await b.idle();
    expect(respond).toHaveBeenCalledTimes(2);
    const [first, second] = respond.mock.calls.map(([input]) => input);
    expect(first).toMatchObject({ channel: "telegram", text: "Anotá comprar pan", createIfMissing: true, stream: false });
    expect(second?.conversationId).toBe(first?.conversationId);
    expect(telegram.sent().map((c) => c.body.text)).toEqual(["Eco: Anotá comprar pan", "Eco: Y leche"]);
    expect(telegram.sent()[0]?.body.parse_mode).toBeUndefined();
    expect(telegram.calls.some((c) => c.method === "sendChatAction")).toBe(true);

    telegram.updates.push(say(3, "/nueva"), say(4, "Hola de nuevo"));
    expect(await b.pollOnce()).toEqual(["new_conversation", "queued"]);
    await b.idle();
    expect(respond.mock.calls[2]?.[0].conversationId).not.toBe(first?.conversationId);
  });

  it("no conversa en grupos ni con bots", async () => {
    const b = bot();
    telegram.updates.push(say(1, "hola", 42, "group", -100), {
      update_id: 2,
      message: { message_id: 2, from: { id: 9, is_bot: true }, chat: { id: 9, type: "private" }, text: "hola" },
    });
    expect(await b.pollOnce()).toEqual(["ignored_group", "ignored"]);
    expect(telegram.sent()).toHaveLength(0);
    expect(respond).not.toHaveBeenCalled();
  });

  it("a un desconocido le da un código una sola vez y no lo deja entrar hasta aprobarlo", async () => {
    const b = bot([]);
    telegram.updates.push(say(1, "hola", 77), say(2, "¿hola?", 77));
    expect(await b.pollOnce()).toEqual(["pairing", "pairing_pending"]);
    expect(respond).not.toHaveBeenCalled();
    expect(telegram.sent()).toHaveLength(1);
    const text = String(telegram.sent()[0]?.body.text);
    const shown = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text)?.[1];
    expect(shown).toBeDefined();

    const { requests } = await access.list();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ userId: "77", chatId: "77", name: "Iván", username: "ivan" });
    await access.approve(shown!.toLowerCase(), "panel");

    telegram.updates.push(say(3, "ahora sí", 77));
    expect(await b.pollOnce()).toEqual(["queued"]);
    await b.idle();
    expect(respond).toHaveBeenCalledTimes(1);

    await access.revoke("77");
    telegram.updates.push(say(4, "¿sigo?", 77));
    expect(await b.pollOnce()).toEqual(["pairing"]);
  });

  it("muestra botones Sí y No que solo valen para la confirmación pendiente", async () => {
    respond.mockImplementationOnce(async (input) => {
      input.onEvent?.({ type: "confirmation_required", id: "call_borrar_1", tool: "task_delete", args: {} });
      records.set(input.conversationId!, {
        id: input.conversationId!,
        channel: "telegram",
        title: "",
        createdAt: "",
        updatedAt: "",
        messages: [],
        pendingConfirmation: { call: { id: "call_borrar_1", name: "task_delete", arguments: {} }, requestedAt: new Date().toISOString() },
      });
      return { conversationId: input.conversationId!, text: "¿Borro la tarea «pan»?", conversation: undefined as never };
    });
    const b = bot();
    telegram.updates.push(say(1, "borrá la tarea pan"));
    await b.pollOnce();
    await b.idle();
    const question = telegram.sent()[0];
    expect(JSON.stringify(question?.body.reply_markup)).toContain("c:y:call_borrar_1");

    const press = (id: number, data: string, from = 42) => ({
      update_id: id,
      callback_query: { id: `q${id}`, from: { id: from, first_name: "X" }, data, message: { message_id: 100, chat: { id: from } } },
    });
    // Otra persona, aunque esté permitida en otro chat, no responde por esta.
    telegram.updates.push(press(2, "c:y:call_borrar_1", 99), press(3, "c:y:otra_cosa"));
    expect(await b.pollOnce()).toEqual(["unauthorized", "stale"]);

    telegram.updates.push(press(4, "c:y:call_borrar_1"));
    expect(await b.pollOnce()).toEqual(["confirmed"]);
    await b.idle();
    expect(respond.mock.calls.at(-1)?.[0]).toMatchObject({ confirmation: "approve", text: "" });
    expect(telegram.calls.some((c) => c.method === "editMessageReplyMarkup")).toBe(true);
  });

  it("avisa si no hay modelo configurado y no filtra errores del proveedor", async () => {
    ready = false;
    const b = bot();
    telegram.updates.push(say(1, "hola"));
    await b.pollOnce();
    await b.idle();
    expect(String(telegram.sent()[0]?.body.text)).toContain("Ajustes > Asistente");
    expect(respond).not.toHaveBeenCalled();

    ready = true;
    respond.mockRejectedValueOnce(new Error("401 sk-secreto inválida"));
    telegram.updates.push(say(2, "hola"));
    await b.pollOnce();
    await b.idle();
    const last = String(telegram.sent().at(-1)?.body.text);
    expect(last).toContain("No pude responder");
    expect(last).not.toContain("sk-secreto");
  });

  it("solo lee texto y corta lo que no entra en un mensaje", async () => {
    const b = bot();
    telegram.updates.push({ update_id: 1, message: { message_id: 1, from: { id: 42 }, chat: { id: 42, type: "private" } } });
    expect(await b.pollOnce()).toEqual(["unsupported"]);

    const long = `${"a".repeat(3000)}\n\n${"b".repeat(3000)}`;
    expect(splitForTelegram(long)).toEqual(["a".repeat(3000), "b".repeat(3000)]);
    expect(splitForTelegram("x".repeat(9000)).map((c) => c.length)).toEqual([4000, 4000, 1000]);
  });
});

describe("códigos de emparejamiento", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-access-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("vencen en una hora, no se repiten por cuenta y tienen tope", async () => {
    let now = new Date("2026-12-17T12:00:00Z");
    const access = createTelegramAccessStore({ storageDir: dir, now: () => now });
    const first = await access.request({ userId: "1", chatId: "1", name: "Ana\u0007" });
    expect(first.fresh).toBe(true);
    expect(first.request.name).toBe("Ana");
    expect((await access.request({ userId: "1", chatId: "1", name: "Ana" })).request.code).toBe(first.request.code);

    now = new Date("2026-12-17T13:00:01Z");
    expect((await access.list()).requests).toHaveLength(0);
    await expect(access.approve(first.request.code, "panel")).rejects.toThrow("venció");

    for (let i = 0; i < 20; i += 1) await access.request({ userId: String(100 + i), chatId: String(100 + i), name: "x" });
    await expect(access.request({ userId: "999", chatId: "999", name: "x" })).rejects.toThrow("demasiadas");
  });

  it("acepta el código con guion o en minúsculas y rechaza lo que no es un código", () => {
    expect(normalizePairingCode("abcd-2345")).toBe("ABCD2345");
    expect(normalizePairingCode(" ABCD 2345 ")).toBe("ABCD2345");
    expect(normalizePairingCode("ABCD-0001")).toBeNull();
    expect(normalizePairingCode("../../etc")).toBeNull();
  });
});
