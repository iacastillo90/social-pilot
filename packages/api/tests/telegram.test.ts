import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createLogger,
  FileQuotaStore,
  UncertainResultError,
  type NetworkPublisher,
} from "@social-pilot/core";

import { createApprovalExecutor, createTelegramBot, telegramConfigFromEnv } from "@social-pilot/api";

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
  let facebook: NetworkPublisher | undefined;

  const config = { token: "123:abc", allowedChatIds: ["555"], allowedUserIds: ["42"] };

  function bot() {
    return createTelegramBot({
      config,
      approvalsStore,
      service,
      executor: createApprovalExecutor({ service, approvalsStore, logger: createLogger({ service: "test", level: "error", write: () => undefined }) }),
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
    service = new ActionService({ approvalsStore, auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"), resolveNetworkPublisher: async () => facebook });
    facebook = undefined;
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
    expect(JSON.stringify(sent?.body.reply_markup)).toContain(`x:${action.id}:${action.payloadHash.slice(0, 16)}`);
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

  const texts = (method: string) => telegram.calls.filter((c) => c.method === method).map((c) => String(c.body.text));

  it("aprobar y publicar: sale una vez y el resultado llega al mismo chat", async () => {
    const publish = vi.fn(async () => ({ externalId: "9", url: "https://www.facebook.com/9" }));
    facebook = { publish };
    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
    const b = bot();
    await b.notifyPending();
    expect(JSON.stringify(telegram.calls.at(-1)?.body.reply_markup)).toContain("Aprobar y publicar");
    const data = `x:${action.id}:${action.payloadHash.slice(0, 16)}`;
    telegram.updates.push(press(1, data), press(2, data));
    expect(await b.pollOnce()).toEqual(["approved", "stale"]);
    await b.idle();

    expect(publish).toHaveBeenCalledTimes(1);
    expect(await approvalsStore.get(action.id)).toMatchObject({ status: "executed", approvedBy: "Iván (Telegram)", requestedFrom: { channel: "telegram", ref: "555" } });
    const result = telegram.calls.filter((c) => c.method === "sendMessage").at(-1);
    expect(result?.body.chat_id).toBe("555");
    expect(String(result?.body.text)).toMatch(/^Listo: se publicó en Facebook\.\nhttps:\/\/www\.facebook\.com\/9/);
    expect(await b.reportOutcomes()).toBe(0);
  });

  it("cuenta por qué no salió y no reintenta un resultado incierto", async () => {
    const publish = vi.fn(async (): Promise<never> => {
      throw new UncertainResultError("Resultado incierto: se cortó");
    });
    facebook = { publish };
    const doubtful = await service.draftPost({ text: "uno", visibility: "PUBLIC", network: "facebook" });
    const offline = await service.draftPost({ text: "dos", visibility: "PUBLIC" });
    const b = bot();
    telegram.updates.push(press(1, `x:${doubtful.id}:${doubtful.payloadHash.slice(0, 16)}`), press(2, `x:${offline.id}:${offline.payloadHash.slice(0, 16)}`));
    await b.pollOnce();
    await b.idle();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(texts("sendMessage").some((t) => t.startsWith("No sé si salió en Facebook"))).toBe(true);
    expect(texts("sendMessage").some((t) => t.startsWith("Quedó aprobada, pero no salió en LinkedIn: falta conectarla en Ajustes."))).toBe(true);
    // Sin conectar sigue aprobada, y conectarla después no la dispara sola.
    expect(await approvalsStore.get(offline.id)).toMatchObject({ status: "approved" });
    expect(await service.listExecuteRequests()).toEqual([]);
  });

  it("si TikTok rechaza después un video ya subido, el mismo bot lo cuenta", async () => {
    facebook = { publish: async () => ({ externalId: "pub-1" }), checkDelivery: async () => ({ state: "rejected", reason: "TikTok marcó la publicación como riesgosa" }) };
    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "tiktok", videoMediaId: "vid" });
    const b = bot();
    await service.approve(action.id, { by: "Iván (Telegram)", execute: { channel: "telegram", ref: "555" } });
    await service.executeRequested(action.id);
    expect(await b.reportOutcomes()).toBe(1);
    await service.checkDeliveries(new Date(Date.now() + 60_000));
    expect(await b.reportOutcomes()).toBe(1);
    expect(await b.reportOutcomes()).toBe(0);
    expect(texts("sendMessage").at(-1)).toMatch(/^No se publicó en TikTok: TikTok marcó la publicación como riesgosa\./);
  });

  it("si Telegram falla al avisar, el resultado se cuenta en la vuelta siguiente", async () => {
    facebook = { publish: async () => ({ externalId: "9" }) };
    const action = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
    await service.approve(action.id, { by: "Iván (Telegram)", execute: { channel: "telegram", ref: "555" } });
    await service.executeRequested(action.id);
    const working = telegram.fn;
    telegram.fn = (async () => new Response("{}", { status: 500 })) as typeof fetch;
    expect(await bot().reportOutcomes()).toBe(0);
    telegram.fn = working;
    expect(await bot().reportOutcomes()).toBe(1);
    expect(await bot().reportOutcomes()).toBe(0);
  });

  it("un resultado que Telegram no acepta no frena a los demás, y no se parten emojis", async () => {
    facebook = { publish: async () => ({ externalId: "9" }) };
    for (const text of ["mala", `buena ${"😀".repeat(300)}`, `x${"😀".repeat(300)}`]) {
      const action = await service.draftPost({ text, visibility: "PUBLIC", network: "facebook" });
      await service.approve(action.id, { by: "Iván", execute: { channel: "telegram", ref: "555" } });
      await service.executeRequested(action.id);
    }
    const working = telegram.fn;
    telegram.fn = (async (input: string, init?: RequestInit) =>
      String(init?.body).includes("mala") ? new Response("{}", { status: 400 }) : working(input, init)) as typeof fetch;
    expect(await bot().reportOutcomes()).toBe(2);
    expect(texts("sendMessage").every((t) => !/\p{Surrogate}/u.test(t))).toBe(true);
  });

  it("un botón viejo, que decía Aprobar, solo aprueba; y WhatsApp conserva ese botón", async () => {
    const publish = vi.fn(async () => ({ externalId: "9" }));
    facebook = { publish };
    const post = await service.draftPost({ text: "viejo", visibility: "PUBLIC", network: "facebook" });
    const message = await service.draftMessage({ to: "56912345678", text: "Hola" });
    const b = bot();
    await b.notifyPending();
    const messageNotice = telegram.calls.filter((c) => c.method === "sendMessage" && String(c.body.text).includes("WhatsApp")).at(-1);
    expect(messageNotice?.body.reply_markup).toEqual({
      inline_keyboard: [
        [
          { text: "Aprobar", callback_data: `a:${message.id}:${message.payloadHash.slice(0, 16)}` },
          { text: "Rechazar", callback_data: `r:${message.id}:${message.payloadHash.slice(0, 16)}` },
        ],
      ],
    });
    // Ni siquiera un botón armado a mano con `x` envía un WhatsApp.
    telegram.updates.push(press(1, `a:${post.id}:${post.payloadHash.slice(0, 16)}`), press(2, `x:${message.id}:${message.payloadHash.slice(0, 16)}`));
    expect(await b.pollOnce()).toEqual(["approved", "approved"]);
    await b.idle();
    expect(publish).not.toHaveBeenCalled();
    expect((await approvalsStore.get(message.id))?.status).toBe("approved");
    expect(texts("editMessageText").filter((t) => t.includes("Se publica desde el panel o a la hora programada."))).toHaveLength(2);
  });

  it("no muestra el token en los errores", async () => {
    const failing = createTelegramBot({
      config,
      approvalsStore,
      service,
      executor: createApprovalExecutor({ service, approvalsStore, logger: createLogger({ service: "test", level: "error", write: () => undefined }) }),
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
