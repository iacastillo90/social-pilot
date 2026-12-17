import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createNetworkPublisherResolver, type MediaAccess } from "@social-pilot/adapters";
import { createCredentialsStore, type CredentialsStore } from "@social-pilot/core";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** fetch falso: responde según la URL y guarda cada llamada. Nunca sale a internet. */
function fakeFetch(routes: Array<[RegExp, (call: Call) => Response | Promise<Response>]>) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : init?.body,
    };
    calls.push(call);
    const route = routes.find(([re]) => re.test(url));
    if (!route) return new Response("not found", { status: 404 });
    return route[1](call);
  }) as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

function media(files: Record<string, { kind: string; contentType: string }>, publicUrl?: (id: string) => string): MediaAccess {
  return {
    async read(id) {
      const file = files[id];
      if (!file) throw new Error("missing");
      return { bytes: JPEG, ...file };
    },
    ...(publicUrl ? { publicUrl } : {}),
  };
}

describe("publicadores de otras redes", () => {
  let dir: string;
  let credentials: CredentialsStore;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "networks-test-"));
    credentials = createCredentialsStore(dir, undefined);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("sin credenciales la red no está conectada", async () => {
    const resolve = createNetworkPublisherResolver({ credentials, env: {} });
    for (const network of ["facebook", "instagram", "tiktok", "whatsapp"] as const) {
      expect(await resolve(network)).toBeUndefined();
    }
  });

  it("Facebook publica texto en el feed y una foto con los bytes", async () => {
    await credentials.updateNetwork("facebook", { pageId: "123", pageAccessToken: "page-token" });
    const { fn, calls } = fakeFetch([
      [/\/123\/feed$/, () => json({ id: "123_1" })],
      [/\/123\/photos$/, () => json({ id: "photo", post_id: "123_2" })],
    ]);
    const resolve = createNetworkPublisherResolver({
      credentials,
      env: {},
      fetchFn: fn,
      baseUrls: { graph: "https://graph.test" },
      media: media({ img: { kind: "post_image", contentType: "image/jpeg" } }),
    });
    const fb = await resolve("facebook");
    await expect(fb?.publish({ text: "Hola", visibility: "PUBLIC" })).resolves.toEqual({
      externalId: "123_1",
      url: "https://www.facebook.com/123_1",
    });
    expect(calls[0]?.url).toBe("https://graph.test/v21.0/123/feed");
    expect(calls[0]?.headers.authorization).toBe("Bearer page-token");
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ message: "Hola" });

    await expect(fb?.publish({ text: "Con foto", visibility: "PUBLIC", imageMediaId: "img" })).resolves.toMatchObject({ externalId: "123_2" });
    const form = calls[1]?.body as FormData;
    expect(form.get("caption")).toBe("Con foto");
    expect(form.get("source")).toBeInstanceOf(Blob);
  });

  it("Instagram crea el contenedor con la URL pública, espera y publica", async () => {
    await credentials.updateNetwork("instagram", { igUserId: "ig1", accessToken: "ig-token" });
    let polls = 0;
    const { fn, calls } = fakeFetch([
      [/\/ig1\/media$/, () => json({ id: "container" })],
      [/\/container\?fields=status_code$/, () => json({ status_code: ++polls < 2 ? "IN_PROGRESS" : "FINISHED" })],
      [/\/ig1\/media_publish$/, () => json({ id: "media-9" })],
    ]);
    const files = { img: { kind: "post_image", contentType: "image/jpeg" } };
    const resolve = createNetworkPublisherResolver({
      credentials,
      env: {},
      fetchFn: fn,
      baseUrls: { graph: "https://graph.test" },
      instagramPollMs: 0,
      media: media(files, (id) => `https://pilot.example/api/public-media/${id}?sig=x`),
    });
    const ig = await resolve("instagram");
    await expect(ig?.publish({ text: "Foto", visibility: "PUBLIC", imageMediaId: "img" })).resolves.toEqual({ externalId: "media-9" });
    expect(JSON.parse(calls[0]?.body as string)).toEqual({ image_url: "https://pilot.example/api/public-media/img?sig=x", caption: "Foto" });
    expect(JSON.parse(calls.at(-1)?.body as string)).toEqual({ creation_id: "container" });

    const noPublicUrl = createNetworkPublisherResolver({ credentials, env: {}, fetchFn: fn, media: media(files) });
    await expect((await noPublicUrl("instagram"))?.publish({ text: "x", visibility: "PUBLIC", imageMediaId: "img" })).rejects.toThrow("PUBLIC_URL");
  });

  it("TikTok sube el video y renueva el token vencido", async () => {
    await credentials.updateNetwork("tiktok", {
      accessToken: "old",
      refreshToken: "refresh-1",
      clientKey: "key",
      clientSecret: "secret",
    });
    let initCalls = 0;
    const { fn, calls } = fakeFetch([
      [/\/v2\/oauth\/token\/$/, () => json({ access_token: "new", refresh_token: "refresh-2", refresh_expires_in: 31_536_000 })],
      [
        /\/v2\/post\/publish\/video\/init\/$/,
        (call) =>
          ++initCalls === 1 || call.headers.authorization !== "Bearer new"
            ? json({ error: { code: "access_token_invalid" } }, 401)
            : json({ data: { publish_id: "pub-1", upload_url: "https://upload.test/put" }, error: { code: "ok" } }),
      ],
      [/upload\.test\/put$/, () => new Response(null, { status: 201 })],
    ]);
    const resolve = createNetworkPublisherResolver({
      credentials,
      env: { TIKTOK_PRIVACY: "SELF_ONLY" },
      fetchFn: fn,
      baseUrls: { tiktok: "https://tiktok.test" },
      media: media({ vid: { kind: "post_video", contentType: "video/mp4" } }),
    });
    const tiktok = await resolve("tiktok");
    await expect(tiktok?.publish({ text: "Video", visibility: "PUBLIC", videoMediaId: "vid" })).resolves.toEqual({ externalId: "pub-1" });
    const init = calls.filter((c) => c.url.endsWith("/init/")).at(-1);
    expect(JSON.parse(init?.body as string).post_info).toEqual({ title: "Video", privacy_level: "SELF_ONLY" });
    expect(calls.at(-1)?.headers["content-range"]).toBe(`bytes 0-${JPEG.length - 1}/${JPEG.length}`);
    const saved = await credentials.read();
    expect(saved.networks.tiktok?.accessToken).toBe("new");
    expect(saved.networks.tiktok?.refreshToken).toBe("refresh-2");
    // Guarda cuándo vence el refresh token nuevo, que es lo que limita la conexión.
    const expiry = Date.parse(saved.networks.tiktok?.tokenExpiresAt ?? "");
    expect(expiry - Date.now()).toBeGreaterThan(364 * 86_400_000);
  });

  it("WhatsApp manda texto por la Cloud API y muestra el error sin el token", async () => {
    const { fn, calls } = fakeFetch([
      [/\/555\/messages$/, (call) =>
        JSON.parse(call.body as string).to === "56900000000"
          ? json({ error: { message: "Re-engagement message" } }, 400)
          : json({ messages: [{ id: "wamid.1" }] })],
    ]);
    const resolve = createNetworkPublisherResolver({
      credentials,
      env: { WHATSAPP_PHONE_NUMBER_ID: "555", WHATSAPP_ACCESS_TOKEN: "wa-secret" },
      fetchFn: fn,
      baseUrls: { graph: "https://graph.test" },
    });
    const wa = await resolve("whatsapp");
    await expect(wa?.publish({ network: "whatsapp", to: "56912345678", text: "Hola" })).resolves.toEqual({ externalId: "wamid.1" });
    expect(JSON.parse(calls[0]?.body as string)).toMatchObject({
      messaging_product: "whatsapp",
      to: "56912345678",
      type: "text",
      text: { body: "Hola" },
    });
    const failure = wa?.publish({ network: "whatsapp", to: "56900000000", text: "Hola" });
    await expect(failure).rejects.toThrow("Re-engagement message");
    await expect(failure).rejects.not.toThrow("wa-secret");
  });

  it("WhatsApp explica la ventana de 24 h y manda plantillas con sus valores", async () => {
    const { fn, calls } = fakeFetch([
      [/\/555\/messages$/, (call) => {
        const body = JSON.parse(call.body as string) as { type: string; template?: { name: string } };
        if (body.type === "text") return json({ error: { message: "Re-engagement message", code: 131047 } }, 400);
        if (body.template?.name === "no_existe") return json({ error: { message: "Template name does not exist", code: 132001 } }, 404);
        return json({ messages: [{ id: "wamid.2" }] });
      }],
    ]);
    const resolve = createNetworkPublisherResolver({
      credentials,
      env: { WHATSAPP_PHONE_NUMBER_ID: "555", WHATSAPP_ACCESS_TOKEN: "wa-secret" },
      fetchFn: fn,
      baseUrls: { graph: "https://graph.test" },
    });
    const wa = await resolve("whatsapp");

    await expect(wa?.publish({ network: "whatsapp", to: "56912345678", text: "Hola" })).rejects.toThrow(
      "Redacta el mensaje con una plantilla aprobada",
    );

    const template = { name: "seguimiento_pedido", language: "es", params: ["Ana", "martes"] };
    await expect(
      wa?.publish({ network: "whatsapp", to: "56912345678", text: "Plantilla seguimiento_pedido (es): Ana · martes", template }),
    ).resolves.toEqual({ externalId: "wamid.2" });
    expect(JSON.parse(calls.at(-1)?.body as string)).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "56912345678",
      type: "template",
      template: {
        name: "seguimiento_pedido",
        language: { code: "es" },
        components: [{ type: "body", parameters: [{ type: "text", text: "Ana" }, { type: "text", text: "martes" }] }],
      },
    });

    const missing = wa?.publish({
      network: "whatsapp",
      to: "56912345678",
      text: "Plantilla no_existe (es)",
      template: { name: "no_existe", language: "es", params: [] },
    });
    await expect(missing).rejects.toThrow("la plantilla no_existe (es) no se pudo usar");
    await expect(missing).rejects.toThrow("Template name does not exist");
    expect(JSON.parse(calls.at(-1)?.body as string).template).toEqual({ name: "no_existe", language: { code: "es" } });
  });
});
