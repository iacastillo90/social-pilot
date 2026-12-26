import { describe, expect, it, vi } from "vitest";

import { createFacebookPublisher } from "../src/networks/facebook.js";
import { createInstagramPublisher } from "../src/networks/instagram.js";
import { createWhatsAppPublisher } from "../src/networks/whatsapp.js";
import { OfficialApiAdapterImpl } from "@social-pilot/adapters";
import { UncertainResultError } from "@social-pilot/core";

const facebook = (fetchFn: typeof fetch) => createFacebookPublisher({ pageId: "1", pageAccessToken: "t", fetchFn }).publish({ text: "Hola" });
const linkedin = (fetchFn: typeof fetch) =>
  new OfficialApiAdapterImpl({ accessToken: "t", apiVersion: "202611", authorUrn: "urn:li:person:1", fetchFn }).publishPost({ text: "Hola", visibility: "PUBLIC" });
const instagram = (fetchFn: typeof fetch) =>
  createInstagramPublisher({ igUserId: "1", accessToken: "t", fetchFn, pollMs: 0 }).publish({ text: "Hola", imageUrl: "https://example.com/a.jpg" });

const failing = (code: string) =>
  vi.fn(async () => {
    throw new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
  });
const status = (code: number) => vi.fn(async () => new Response("{}", { status: code }));

describe("resultado incierto al publicar", () => {
  it.each([
    ["Facebook", facebook],
    ["LinkedIn", linkedin],
  ])("%s: un corte o un 5xx es incierto y no se repite; sin conexión o con un 4xx, no salió", async (_name, publish) => {
    for (const fetchFn of [failing("ECONNRESET"), failing("UND_ERR_HEADERS_TIMEOUT"), status(502)]) {
      await expect(publish(fetchFn as unknown as typeof fetch)).rejects.toBeInstanceOf(UncertainResultError);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
    for (const fetchFn of [failing("ECONNREFUSED"), failing("ENOTFOUND"), status(400), status(403)]) {
      const error = await publish(fetchFn as unknown as typeof fetch).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UncertainResultError);
    }
  });

  it("Facebook: aceptó pero la respuesta no se puede leer", async () => {
    await expect(facebook((async () => new Response("<html>", { status: 200 })) as typeof fetch)).rejects.toBeInstanceOf(UncertainResultError);
  });

  it("Instagram: preparar la imagen no publica; el último paso sí puede quedar en duda", async () => {
    const prepare = await instagram(status(500) as unknown as typeof fetch).catch((e: unknown) => e);
    expect(prepare).not.toBeInstanceOf(UncertainResultError);
    const last = (async (url: string) =>
      url.endsWith("/media_publish") ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ id: "c", status_code: "FINISHED" }))) as unknown as typeof fetch;
    await expect(instagram(last)).rejects.toBeInstanceOf(UncertainResultError);
  });

  it("WhatsApp conserva sus errores de siempre", async () => {
    const send = (fetchFn: unknown) => createWhatsAppPublisher({ phoneNumberId: "1", accessToken: "t", fetchFn: fetchFn as typeof fetch }).send({ to: "56912345678", text: "Hola" });
    await expect(send(status(500))).rejects.toMatchObject({ name: "NetworkApiError", status: 500 });
    await expect(send(failing("ECONNRESET"))).rejects.toThrow("fetch failed");
  });
});
