import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { UNCERTAIN_META } from "@social-pilot/core";

import { startMcpHttpServer, type RunningMcpHttpServer } from "../src/http.js";
import { WhatsAppWebBridge } from "../src/whatsapp-web/bridge.js";
import { createExtensionRoutes, createWhatsAppWebServer } from "../src/whatsapp-web/server.js";

const TOKEN = "token-de-prueba-123";
const PHONE = "+56 9 1234 5678";
const ready = { tab: 1, state: "ready" } as const;

describe("puente con la pestaña de WhatsApp Web", () => {
  const bridgeWith = (sendTimeoutMs = 2000) => new WhatsAppWebBridge({ pollWaitMs: 20, sendTimeoutMs });

  it("no acepta un mensaje sin una sesión abierta", async () => {
    let now = 0;
    const bridge = new WhatsAppWebBridge({ pollWaitMs: 1, now: () => now });
    await expect(bridge.send({ to: PHONE, text: "Hola" })).rejects.toThrow(/No se envió.*pestaña/);
    await bridge.poll(ready);
    expect(bridge.status()).toBe("ready");
    now = 60_000;
    expect(bridge.status()).toBe("closed");
    const gone = new AbortController();
    gone.abort();
    await bridge.poll({ tab: 1, state: "login" }, gone.signal);
    await expect(bridge.send({ to: PHONE, text: "Hola" })).rejects.toThrow(/iniciar sesión/);
  });

  it("lleva un mensaje de principio a fin y da permiso una sola vez", async () => {
    const bridge = bridgeWith();
    const waiting = bridge.poll(ready);
    const sent = bridge.send({ to: PHONE, text: "Hola" });
    const job = await waiting;
    expect(job).toMatchObject({ to: "56912345678", text: "Hola", opened: false });
    await expect(bridge.send({ to: PHONE, text: "Otro" })).rejects.toThrow(/otro mensaje/);
    // Otra pestaña no se lo lleva; la misma, después de recargar, sí.
    expect(await bridge.poll({ tab: 2, state: "ready" })).toBeUndefined();
    expect(await bridge.poll({ tab: 1, state: "loading" })).toMatchObject({ id: job!.id, opened: true });
    expect(bridge.begin("otro")).toBe(false);
    expect(bridge.begin(job!.id)).toBe(true);
    expect(bridge.begin(job!.id)).toBe(false);
    expect(await bridge.poll(ready)).toBeUndefined();
    bridge.finish(job!.id, "sent");
    await sent;
  });

  it("lo que vence antes del permiso no salió y ya no puede salir; después, es incierto", async () => {
    const early = bridgeWith(30);
    const firstPoll = early.poll(ready);
    const first = early.send({ to: PHONE, text: "Hola" }).catch((e: Error) => e);
    const job = await firstPoll;
    expect(await first).toMatchObject({ name: "NotDeliveredError" });
    expect(early.begin(job!.id)).toBe(false);

    const late = bridgeWith(30);
    const secondPoll = late.poll(ready);
    const second = late.send({ to: PHONE, text: "Hola" }).catch((e: Error) => e);
    late.begin((await secondPoll)!.id);
    expect(await second).toMatchObject({ name: "UnknownDeliveryError" });
  });

  it("no cree un 'enviado' sin permiso ni un 'no salió' después de darlo", async () => {
    for (const [begin, outcome, name] of [
      [false, "sent", "NotDeliveredError"],
      [true, "failed", "UnknownDeliveryError"],
    ] as const) {
      const bridge = bridgeWith();
      const poll = bridge.poll(ready);
      const result = bridge.send({ to: PHONE, text: "Hola" }).catch((e: Error) => e);
      const { id } = (await poll)!;
      if (begin) bridge.begin(id);
      bridge.finish(id, outcome);
      expect(await result).toMatchObject({ name });
    }
  });
});

describe("servidor de WhatsApp Web", () => {
  let bridge: WhatsAppWebBridge;
  let running: RunningMcpHttpServer;
  let client: Client;
  const post = (route: string, body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${TOKEN}` }) =>
    fetch(`http://127.0.0.1:${running.port}/extension/${route}`, { method: "POST", headers, body: JSON.stringify(body) });

  beforeEach(async () => {
    bridge = new WhatsAppWebBridge({ pollWaitMs: 200, sendTimeoutMs: 2000 });
    running = await startMcpHttpServer(undefined, { port: 0, authToken: TOKEN, createServer: () => createWhatsAppWebServer(bridge), routes: createExtensionRoutes(bridge, TOKEN) });
    client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }) as Parameters<Client["connect"]>[0],
    );
  });
  afterEach(async () => {
    await client.close();
    await running.close();
  });

  it("la extensión necesita la contraseña y una página web no entra ni con ella", async () => {
    expect((await post("poll", ready, {})).status).toBe(401);
    const auth = { Authorization: `Bearer ${TOKEN}` };
    expect((await post("poll", ready, { ...auth, Origin: "https://web.whatsapp.com" })).status).toBe(403);
    expect((await post("begin", { id: "x" }, { ...auth, Origin: "chrome-extension://abcdefghijklmnop" })).status).toBe(200);
    expect((await post("poll", { ...ready, chats: [] })).status).toBe(400);
    expect((await post("otra", {})).status).toBe(404);
  });

  it("enviar no es de lectura, así que pasa por la cola, y la descripción dice si hay sesión", async () => {
    const send = async () => (await client.listTools()).tools.find((t) => t.name === "whatsapp_web_send");
    expect((await send())?.annotations?.readOnlyHint).toBe(false);
    expect((await send())?.description).toContain("ahora no se puede");
    await bridge.poll(ready);
    expect((await send())?.description).toContain("ahora está abierta");
  });

  it("envía por HTTP y separa lo que no salió de lo incierto", async () => {
    const run = async (outcome: string) => {
      const polling = post("poll", ready);
      await expect.poll(() => bridge.status()).toBe("ready");
      const call = client.callTool({ name: "whatsapp_web_send", arguments: { to: PHONE, contactName: "Juan", text: "Hola" } });
      const { job } = (await (await polling).json()) as { job: { id: string } };
      if (outcome !== "failed") await post("begin", { id: job.id });
      await post("finish", { id: job.id, outcome });
      return call;
    };
    expect(await run("sent")).toMatchObject({ content: [{ text: "Enviado desde tu WhatsApp Web." }] });
    const failed = await run("failed");
    expect(failed.isError).toBe(true);
    expect(failed._meta?.[UNCERTAIN_META]).toBeUndefined();
    expect(await run("uncertain")).toMatchObject({ isError: true, _meta: { [UNCERTAIN_META]: true } });
    expect((await client.callTool({ name: "whatsapp_web_send", arguments: { to: PHONE, text: "Hola", confirm: true } })).isError).toBe(true);
  });
});
