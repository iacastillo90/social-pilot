/**
 * Contrato entre el dashboard y la API: el cliente real (src/api.ts) contra el
 * servidor real, en el mismo proceso y con almacenamiento en una carpeta temporal.
 * Si una ruta, un campo o un código de error cambia de un lado y no del otro, falla aquí.
 */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeAdapter } from "@social-pilot/adapters";
import { createApiServer, createMediaStore } from "@social-pilot/api";
import {
  ActionService,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  createDeviceRegistry,
  createDraftLog,
  createPersonaStore,
  createPlanner,
  createProfileStore,
  FileQuotaStore,
} from "@social-pilot/core";

import { api, ApiError, personaApi, setToken } from "../src/api";

const TOKEN = "token-de-prueba-del-dashboard";

describe("contrato dashboard ↔ API", () => {
  let dir: string;
  let server: ReturnType<typeof createApiServer>;
  const realFetch = globalThis.fetch;
  const store = new Map<string, string>();

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "contract-"));
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      mediaStore: createMediaStore({ storageDir: dir, env: {} }),
      profileStore: createProfileStore(dir),
      personaStore: createPersonaStore(dir),
      planner: createPlanner({ storageDir: dir, timeZone: "America/Santiago" }),
      devices: createDeviceRegistry({ storageDir: dir }),
      publisher: new FakeAdapter(),
      credentials: createCredentialsStore(dir, undefined),
      connectors: createConnectorStore({ storageDir: dir }),
      // Servidor MCP falso: una herramienta que lee y una que escribe.
      connectorConnect: async () => ({
        listTools: async () => [
          { name: "list_events", description: "Lista eventos", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
          { name: "create_event", description: "Crea un evento", inputSchema: { type: "object" } },
        ],
        callTool: async (tool) => ({ text: `hecho: ${tool}`, isError: false }),
        close: async () => undefined,
      }),
      authToken: TOKEN,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // El navegador resuelve "/api/..." contra su origen; aquí lo hace este fetch.
    globalThis.fetch = (input, init) => realFetch(typeof input === "string" && input.startsWith("/") ? origin + input : input, init);
    globalThis.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  beforeEach(() => setToken(TOKEN));

  it("sin token la API responde 401 y el cliente lo explica en español", async () => {
    setToken("");
    const error = await api.config().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect((error as ApiError).message).toContain("token del dashboard");
  });

  it("lee la configuración con los campos que usa la portada", async () => {
    const config = await api.config();
    expect(config).toMatchObject({ publishingEnabled: true, authRequired: true, mediaMode: "file" });
    expect(config.networks).toEqual({ facebook: false, instagram: false, tiktok: false, telegram: false, bluesky: false, whatsapp: false });
  });

  it("borrador → aprobar con el hash → publicar, y el registro lo cuenta", async () => {
    const created = await api.createPost({ text: "Hola desde el contrato", visibility: "PUBLIC" });
    expect(created.status).toBe("pending");
    expect((await api.actions("pending")).map((a) => a.id)).toContain(created.id);

    const approved = await api.approve(created, "Ivan");
    expect(approved.status).toBe("approved");
    const executed = await api.execute(approved);
    expect(executed.status).toBe("executed");

    const outcomes = (await api.audit()).filter((e) => e.actionId === created.id).map((e) => e.outcome);
    expect(outcomes).toEqual(["executed", "executing", "approved", "pending"]);
    expect((await api.quota()).used.publish_post).toBeGreaterThanOrEqual(1);
  });

  it("aprobar y ejecutar en un pedido publica una sola vez; WhatsApp no lo admite", async () => {
    const created = await api.createPost({ text: "De una", visibility: "PUBLIC" });
    const results = await Promise.allSettled([api.approveAndRun(created, "Ivan"), api.approveAndRun(created, "Ivan")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await api.audit()).filter((e) => e.actionId === created.id && e.outcome === "executing")).toHaveLength(1);

    const message = await api.createMessage("56912345678", { text: "Hola" });
    const error = await api.approveAndRun(message).catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(400);
    expect((await api.actions("pending")).map((a) => a.id)).toContain(message.id);
  });

  it("un hash viejo no aprueba: el cliente pide volver a leer", async () => {
    const created = await api.createPost({ text: "Versión uno", visibility: "PUBLIC" });
    const edited = await api.edit(created, { text: "Versión dos", visibility: "PUBLIC" });
    expect(edited.payloadHash).not.toBe(created.payloadHash);

    const error = await api.approve(created).catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(409);
    expect((error as ApiError).message).toContain("Vuelve a leerlo");

    const rejected = await api.reject(edited, "Ivan", "No es mi tono");
    expect(rejected.status).toBe("rejected");
  });

  it("sube, lista, descarga y borra un archivo con la cabecera del cliente", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const asset = await api.media.upload("post_image", new File([png], "foto.png", { type: "image/png" }));
    expect(asset).toMatchObject({ kind: "post_image", contentType: "image/png", size: png.length });
    expect((await api.media.list("post_image")).assets.map((a) => a.id)).toContain(asset.id);
    const blob = await api.media.blob(asset.id);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(png);
    expect(await api.media.remove(asset.id)).toEqual({ ok: true });
  });

  it("organizador: tareas, recordatorios y notificaciones", async () => {
    const task = await api.planner.create("tasks", { title: "Pagar la luz" });
    expect((await api.planner.list("tasks")).map((t) => t.id)).toContain(task.id);
    const done = await api.planner.update("tasks", task.id, { status: "done" });
    expect(done).toMatchObject({ status: "done" });
    expect(await api.planner.remove("tasks", task.id)).toMatchObject({ ok: true });

    const error = await api.planner.create("reminders", { text: "Llamar", at: "el jueves" }).catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(400);
    expect(Array.isArray(await api.notifications.unseen())).toBe(true);
  });

  it("memoria: bloques, recuerdos inferidos, registro y búsqueda", async () => {
    const blocks = await api.memory.blocks();
    expect(blocks.map((b) => b.id)).toEqual(["persona", "preferencias", "contexto"]);
    expect(await api.memory.setBlock("contexto", "Mudanza en marzo")).toMatchObject({ id: "contexto", text: "Mudanza en marzo" });

    const fact = await api.planner.create("memory", { text: "Le gusta el jazz" });
    expect(fact.status).toBe("confirmed");
    expect((await api.memory.confirm(fact.id)).status).toBe("confirmed");

    const entry = await api.memory.addJournal("Se eligió la empresa de mudanzas");
    expect((await api.memory.journal()).map((e) => e.id)).toContain(entry.id);
    const hits = await api.memory.search("mudanzas");
    expect(hits[0]).toMatchObject({ kind: "journal", ref: entry.id });
    expect(await api.memory.removeJournal(entry.id)).toMatchObject({ ok: true });
  });

  it("dispositivos de voz: el token se entrega una sola vez", async () => {
    const { device, token } = await api.devices.create("Cocina");
    expect(token.length).toBeGreaterThan(20);
    expect((await api.devices.list()).map((d) => d.id)).toContain(device.id);
    expect(JSON.stringify(await api.devices.list())).not.toContain(token);
    expect((await api.devices.rename(device.id, "Living")).name).toBe("Living");
    expect(await api.devices.remove(device.id)).toEqual({ ok: true });
  });

  it("conectores: alta con token, permisos por herramienta y la acción en la cola", async () => {
    const created = await api.connectors.create({ id: "cal", name: "Calendario", url: "http://calendar-bridge:8000/mcp", token: "tok-cal-4321" });
    expect(created).toMatchObject({ id: "cal", state: "ok", token: { set: true, masked: "••••4321" } });
    expect(created.tools.map((t) => [t.name, t.decision])).toEqual([
      ["list_events", "allow"],
      ["create_event", "approve"],
    ]);
    const updated = await api.connectors.update("cal", { tools: { list_events: "approve" } });
    expect(updated.tools[0]!.decision).toBe("approve");
    expect((await api.connectors.test("cal")).state).toBe("ok");
    expect(JSON.stringify(await api.connectors.list())).not.toContain("tok-cal");

    const service = new ActionService({ approvalsStore: createApprovalsStore(dir), auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "America/Santiago") });
    const queued = await service.queueConnectorCall({ connector: "cal", connectorName: "Calendario", tool: "create_event", args: { title: "Dentista" } });
    const listed = (await api.actions("pending")).find((a) => a.id === queued.id)!;
    expect(listed).toMatchObject({ type: "connector_call", network: null, payload: { connectorName: "Calendario", summary: "Calendario · create_event\ntitle: Dentista" } });
    const executed = await api.execute(await api.approve(listed, "Iván"));
    expect(executed).toMatchObject({ status: "executed", result: { text: "hecho: create_event" } });
    expect(await api.connectors.remove("cal")).toEqual({ deleted: "cal" });
  });

  it("perfil y perfil formal", async () => {
    const saved = await api.profile.save({ headline: "Arquitecto de software" });
    expect(saved.profile.headline.value).toBe("Arquitecto de software");
    const desired = await api.profile.saveDesired({ location: "Santiago, Chile" });
    expect(desired.profile.desired.location).toBe("Santiago, Chile");

    const withNote = await personaApi.addNote({ title: "Charla", text: "Di una charla sobre agentes" });
    expect(withNote.persona.findings.some((f) => f.title === "Charla")).toBe(true);
    const plan = await personaApi.savePlan({ postsPerWeek: 2, topics: ["agentes"] });
    expect(plan.persona.plan).toMatchObject({ postsPerWeek: 2, topics: ["agentes"] });
    // Sin LLM configurado, sintetizar falla con un mensaje que dice qué hacer.
    const error = await personaApi.synthesize().catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(400);
  });

  it("el chat sin asistente configurado responde 501, no un error interno", async () => {
    const error = await api.chat.list().catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(501);
  });
});
