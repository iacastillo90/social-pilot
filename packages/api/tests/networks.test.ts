/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore, type NetworkPublisher } from "@social-pilot/core";

import {
  createApiServer,
  createMediaAccess,
  createMediaStore,
  isPublicHttpsUrl,
  loadPublicMediaSecret,
  signPublicMediaPath,
  verifyPublicMediaSignature,
} from "@social-pilot/api";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
/** Cabecera mínima de un MP4: tamaño de caja + "ftyp" + marca. */
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
const CLIENT = { "X-Social-Pilot-Client": "test" };

describe("otras redes en la API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let secret: Buffer;
  const published: unknown[] = [];

  const facebook: NetworkPublisher = {
    async publish(payload) {
      published.push(payload);
      return { externalId: "fb-1" };
    },
  };

  async function start() {
    secret = await loadPublicMediaSecret(dir);
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      draftLog: createDraftLog(dir),
      mediaStore: createMediaStore({ storageDir: dir, env: {} }),
      resolveNetworkPublisher: async (network) => (network === "facebook" ? facebook : undefined),
      publicMediaSecret: secret,
      authToken: "secret-token",
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const auth = { Authorization: "Bearer secret-token" };
  const post = (p: string, body: unknown) =>
    fetch(`${base}${p}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });

  async function upload(kind: string, type: string, bytes: Buffer, name: string): Promise<any> {
    const form = new FormData();
    form.set("kind", kind);
    form.set("file", new Blob([bytes], { type }), name);
    const res = await fetch(`${base}/api/media`, { method: "POST", headers: { ...auth, ...CLIENT }, body: form });
    return { status: res.status, body: await res.json() };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "api-networks-"));
    published.length = 0;
    await start();
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("dice qué redes están conectadas y redacta, aprueba y publica en Facebook", async () => {
    const config: any = await (await fetch(`${base}/api/config`, { headers: auth })).json();
    expect(config.networks).toEqual({ facebook: true, instagram: false, tiktok: false, telegram: false, bluesky: false, whatsapp: false });

    const created = await post("/api/posts", { network: "facebook", text: "Hola Facebook", visibility: "PUBLIC" });
    expect(created.status).toBe(201);
    const action: any = await created.json();
    expect(action.network).toBe("facebook");

    await post(`/api/actions/${action.id}/approve`, { payloadHash: action.payloadHash, reviewer: "Iván" });
    const executed = await post(`/api/actions/${action.id}/execute`, {});
    expect(executed.status).toBe(200);
    expect(published).toEqual([{ text: "Hola Facebook", visibility: "PUBLIC", network: "facebook" }]);

    const filtered: any = await (await fetch(`${base}/api/actions?network=facebook`, { headers: auth })).json();
    expect(filtered.actions).toHaveLength(1);
    const none: any = await (await fetch(`${base}/api/actions?network=tiktok`, { headers: auth })).json();
    expect(none.actions).toHaveLength(0);
  });

  it("responde 400 cuando la publicación no cumple las reglas de la red", async () => {
    const res = await post("/api/posts", { network: "instagram", text: "sin imagen", visibility: "PUBLIC" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toContain("Instagram");
  });

  it("acepta videos para TikTok y valida que el archivo sea un video", async () => {
    const video = await upload("post_video", "video/mp4", MP4, "clip.mp4");
    expect(video.status).toBe(201);
    const fake = await upload("post_video", "video/mp4", PNG_1X1, "clip.mp4");
    expect(fake.status).toBe(400);

    const ok = await post("/api/posts", { network: "tiktok", text: "Mi video", visibility: "PUBLIC", videoMediaId: video.body.id });
    expect(ok.status).toBe(201);
    const image = await upload("post_image", "image/png", PNG_1X1, "a.png");
    const wrong = await post("/api/posts", { network: "tiktok", text: "x", visibility: "PUBLIC", videoMediaId: image.body.id });
    expect(wrong.status).toBe(400);
  });

  it("redacta mensajes de WhatsApp que esperan aprobación", async () => {
    const res = await post("/api/messages", { to: "+56 9 1234 5678", text: "Hola" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ type: "send_message", network: "whatsapp", status: "pending", payload: { to: "56912345678" } });
    expect((await post("/api/messages", { to: "teléfono-x", text: "Hola" })).status).toBe(400);

    const template = await post("/api/messages", { to: "56912345678", template: { name: "recordatorio_cita", language: "es", params: ["10:30"] } });
    expect(template.status).toBe(201);
    expect(await template.json()).toMatchObject({
      payload: { text: "Plantilla recordatorio_cita (es): 10:30", template: { name: "recordatorio_cita", language: "es", params: ["10:30"] } },
    });
    expect((await post("/api/messages", { to: "56912345678" })).status).toBe(400);
  });

  it("sirve una imagen solo con un enlace firmado y vigente, sin token", async () => {
    const image = await upload("post_image", "image/png", PNG_1X1, "a.png");
    const signed = signPublicMediaPath(secret, image.body.id);
    const res = await fetch(`${base}${signed}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG_1X1)).toBe(true);

    expect((await fetch(`${base}${signed.replace(/sig=.*/, "sig=x")}`)).status).toBe(403);
    expect((await fetch(`${base}${signPublicMediaPath(secret, image.body.id, new Date(Date.now() - 2 * 3600_000))}`)).status).toBe(403);

    const video = await upload("post_video", "video/mp4", MP4, "clip.mp4");
    expect((await fetch(`${base}${signPublicMediaPath(secret, video.body.id)}`)).status).toBe(404);
  });

  it("firma, verifica y solo ofrece enlaces con una URL pública https", async () => {
    const id = "abc";
    const now = new Date("2026-12-16T12:00:00Z");
    const query = new URL(signPublicMediaPath(secret, id, now), "http://x").searchParams;
    expect(verifyPublicMediaSignature(secret, id, query.get("exp"), query.get("sig"), now)).toBe(true);
    expect(verifyPublicMediaSignature(secret, "otro", query.get("exp"), query.get("sig"), now)).toBe(false);
    expect(verifyPublicMediaSignature(secret, id, String(Number(query.get("exp")) + 1), query.get("sig"), now)).toBe(false);
    // La clave queda guardada y se reutiliza.
    expect((await loadPublicMediaSecret(dir)).equals(secret)).toBe(true);

    expect(isPublicHttpsUrl("https://pilot.example.com")).toBe(true);
    expect(isPublicHttpsUrl("http://pilot.example.com")).toBe(false);
    expect(isPublicHttpsUrl("https://localhost:5173")).toBe(false);
    const mediaStore = createMediaStore({ storageDir: dir, env: {} });
    expect(createMediaAccess({ mediaStore, publicUrl: "http://localhost:5173", secret }).publicUrl).toBeUndefined();
    const access = createMediaAccess({ mediaStore, publicUrl: "https://pilot.example.com/", secret });
    expect(access.publicUrl?.(id)).toMatch(/^https:\/\/pilot\.example\.com\/api\/public-media\/abc\?exp=\d+&sig=/);
  });
});
