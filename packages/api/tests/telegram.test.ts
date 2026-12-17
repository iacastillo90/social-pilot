import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ActionService, createApprovalsStore, createAuditLog, FileQuotaStore } from "@social-pilot/core";

import { createTelegramBot, telegramConfigFromEnv } from "@social-pilot/api";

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
  return { fn, calls, updates };
}

describe("aprobaciones por Telegram", () => {
  let dir: string;
  let approvalsStore: ReturnType<typeof createApprovalsStore>;
  let service: ActionService;
  let telegram: ReturnType<typeof fakeTelegram>;

  const config = { token: "123:abc", allowedChatIds: ["555"], allowedUserIds: ["42"] };

  function bot() {
    return createTelegramBot({
      config,
      approvalsStore,
      service,
      storageDir: dir,
      timeZone: "America/Santiago",
      fetchFn: telegram.fn,
      baseUrl: "https://telegram.test",
    });
  }

  const press = (updateId: number, data: string, from = 42, chat = 555) => ({
    update_id: updateId,
    callback_query: { id: `q${updateId}`, from: { id: from, first_name: "Iván" }, data, message: { message_id: 100, chat: { id: chat } } },
  });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-test-"));
    approvalsStore = createApprovalsStore(dir);
    service = new ActionService({ approvalsStore, auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") });
    telegram = fakeTelegram();
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lee la configuración y exige ids permitidos", () => {
    expect(telegramConfigFromEnv({})).toBeUndefined();
    // Con el token solo, el bot conversa con cuentas emparejadas y no aprueba.
    expect(telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: "t" })).toEqual({ token: "t", allowedChatIds: [], allowedUserIds: [] });
    expect(telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALLOWED_CHAT_IDS: "5" })).toMatchObject({ error: expect.stringContaining("van juntas") });
    expect(telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALLOWED_CHAT_IDS: "abc", TELEGRAM_ALLOWED_USER_IDS: "1" })).toMatchObject({
      error: expect.stringContaining("numéricos"),
    });
    expect(telegramConfigFromEnv({ TELEGRAM_BOT_TOKEN: "t", TELEGRAM_ALLOWED_CHAT_IDS: "-100, 5", TELEGRAM_ALLOWED_USER_IDS: "7" })).toEqual({
      token: "t",
      allowedChatIds: ["-100", "5"],
      allowedUserIds: ["7"],
    });
  });

  it("avisa cada pendiente una sola vez, con botones y en texto plano", async () => {
    const action = await service.draftPost({ text: "Hola *mundo*", visibility: "PUBLIC", network: "facebook" });
    const b = bot();
    expect(await b.notifyPending()).toBe(1);
    expect(await b.notifyPending()).toBe(0);
    const sent = telegram.calls.find((c) => c.method === "sendMessage");
    expect(sent?.body.chat_id).toBe("555");
    expect(sent?.body.parse_mode).toBeUndefined();
    expect(String(sent?.body.text)).toContain("Publicación en Facebook");
    expect(String(sent?.body.text)).toContain("Hola *mundo*");
    expect(JSON.stringify(sent?.body.reply_markup)).toContain(`a:${action.id}:${action.payloadHash.slice(0, 16)}`);
  });

  it("aprueba con el hash completo y deja la decisión auditada con el nombre", async () => {
    const action = await service.draftMessage({ to: "56912345678", text: "Hola" });
    const b = bot();
    await b.notifyPending();
    telegram.updates.push(press(1, `a:${action.id}:${action.payloadHash.slice(0, 16)}`));
    expect(await b.pollOnce()).toEqual(["approved"]);
    const decided = await approvalsStore.get(action.id);
    expect(decided?.status).toBe("approved");
    expect(decided?.approvedBy).toBe("Iván (Telegram)");
    expect(telegram.calls.some((c) => c.method === "editMessageText" && String(c.body.text).includes("Aprobada por Iván"))).toBe(true);
    // La misma actualización no se procesa dos veces.
    expect(await b.pollOnce()).toEqual([]);
    expect(telegram.calls.filter((c) => c.method === "getUpdates").at(-1)?.body.offset).toBe(2);
  });

  it("ignora usuarios o chats no permitidos y botones de una versión anterior", async () => {
    const action = await service.draftPost({ text: "uno", visibility: "PUBLIC" });
    const b = bot();
    const prefix = action.payloadHash.slice(0, 16);
    telegram.updates.push(press(1, `a:${action.id}:${prefix}`, 99), press(2, `a:${action.id}:${prefix}`, 42, 777), press(3, "borrar-todo"));
    expect(await b.pollOnce()).toEqual(["unauthorized", "unauthorized", "invalid"]);

    await service.editPost(action.id, { text: "dos", visibility: "PUBLIC" }, { by: "Iván", expectedHash: action.payloadHash });
    telegram.updates.push(press(4, `a:${action.id}:${prefix}`));
    expect(await b.pollOnce()).toEqual(["changed"]);
    expect((await approvalsStore.get(action.id))?.status).toBe("pending");
  });

  it("rechaza y cierra el aviso cuando la decisión se toma en otro lado", async () => {
    const first = await service.draftPost({ text: "uno", visibility: "PUBLIC" });
    const second = await service.draftPost({ text: "dos", visibility: "PUBLIC" });
    const b = bot();
    await b.notifyPending();
    telegram.updates.push(press(1, `r:${first.id}:${first.payloadHash.slice(0, 16)}`));
    expect(await b.pollOnce()).toEqual(["rejected"]);
    expect((await approvalsStore.get(first.id))?.status).toBe("rejected");

    await service.approve(second.id, { by: "Iván (dashboard)", expectedHash: second.payloadHash });
    await b.notifyPending();
    const closed = telegram.calls.filter((c) => c.method === "editMessageText").at(-1);
    expect(String(closed?.body.text)).toContain("Aprobada.");
    telegram.updates.push(press(2, `a:${second.id}:${second.payloadHash.slice(0, 16)}`));
    expect(await b.pollOnce()).toEqual(["stale"]);
  });

  it("no muestra el token en los errores", async () => {
    const failing = createTelegramBot({
      config,
      approvalsStore,
      service,
      storageDir: dir,
      fetchFn: (async () => {
        throw new Error("connect ECONNREFUSED https://telegram.test/bot123:abc/getUpdates");
      }) as typeof fetch,
    });
    const error = await failing.pollOnce().catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain("123:abc");
  });
});
