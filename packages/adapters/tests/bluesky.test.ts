import { describe, expect, it } from "vitest";

import { blueskyFacets, createBlueskyPublisher, stripImageMetadata } from "@social-pilot/adapters";

const enc = (text: string) => [...new TextEncoder().encode(text)];
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
const contains = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(text);

/** EXIF little endian con orientación 6 y un dato privado detrás. */
const EXIF = [...enc("Exif"), 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, ...enc("GPS-SECRETO")];
const ICC = [...enc("ICC_PROFILE"), 0, 1, 1, 7];
const SCAN = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

/** JPEG mínimo de 640x480, con dos pasadas y otra foto pegada al final. */
const JPEG = Uint8Array.from([
  0xff, 0xd8,
  ...segment(0xe0, enc("JFIF\0")),
  ...segment(0xe1, EXIF),
  ...segment(0xe1, enc("http://ns.adobe.com/xap/1.0/\0XMP-SECRETO")),
  ...segment(0xe2, ICC),
  ...segment(0xfe, enc("COMENTARIO")),
  ...segment(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0]),
  ...SCAN,
  ...segment(0xc4, [0, 0xff, 0xd9]), // FF D9 dentro de una tabla: no es el final
  ...SCAN,
  0xff, 0xd9,
  ...enc("OTRA-FOTO-SECRETA"),
]);

function chunk(type: string, body: number[]): number[] {
  const n = body.length;
  return [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...enc(type), ...body, 0, 0, 0, 0];
}

describe("quitar los datos privados de una imagen", () => {
  it("JPEG: quita ubicación, XMP, comentarios y lo que viene pegado; conserva imagen, color y orientación", () => {
    const { bytes, width, height } = stripImageMetadata(JPEG, "image/jpeg");
    for (const secret of ["GPS-SECRETO", "XMP-SECRETO", "COMENTARIO", "OTRA-FOTO"]) expect(contains(bytes, secret)).toBe(false);
    expect(contains(bytes, "ICC_PROFILE")).toBe(true);
    expect(Buffer.from(bytes).includes(Buffer.from([...segment(0xc4, [0, 0xff, 0xd9]), ...SCAN, 0xff, 0xd9]))).toBe(true);
    // Orientación 6: se ve de costado, 480 de ancho.
    expect({ width, height }).toEqual({ width: 480, height: 640 });
    expect([...bytes.subarray(2, 4)]).toEqual([0xff, 0xe0]);
    // Volver a limpiarla no cambia nada: el EXIF mínimo se lee y conserva la orientación.
    expect(stripImageMetadata(bytes, "image/jpeg")).toEqual({ bytes, width: 480, height: 640 });
  });

  it("PNG: quita texto y EXIF; una imagen ilegible se rechaza en vez de publicarse sin limpiar", () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ...chunk("IHDR", [0, 0, 0, 20, 0, 0, 0, 10, 8, 2, 0, 0, 0]),
      ...chunk("tEXt", enc("SECRETO")),
      ...chunk("eXIf", enc("SECRETO")),
      ...chunk("IDAT", [1, 2, 3]),
      ...chunk("IEND", []),
      ...enc("SECRETO"),
    ]);
    const clean = stripImageMetadata(png, "image/png");
    expect(contains(clean.bytes, "SECRETO")).toBe(false);
    expect(contains(clean.bytes, "IDAT")).toBe(true);
    expect(clean).toMatchObject({ width: 20, height: 10 });
    expect(() => stripImageMetadata(Uint8Array.from([1, 2, 3]), "image/png")).toThrow("No se pudo leer");
    expect(() => stripImageMetadata(JPEG.subarray(0, 30), "image/jpeg")).toThrow("No se pudo leer");
  });
});

describe("Bluesky", () => {
  type Call = { url: string; auth: string | null; body: unknown };

  function fake(over: Record<string, () => Response | Promise<Response>> = {}) {
    const calls: Call[] = [];
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const replies: Record<string, () => Response | Promise<Response>> = {
      createSession: () => json({ accessJwt: "jwt", refreshJwt: "r", did: "did:plc:abc", handle: "ana.bsky.social" }),
      uploadBlob: () => json({ blob: { $type: "blob", ref: { $link: "cid" }, mimeType: "image/jpeg", size: 1 } }),
      createRecord: () => json({ uri: "at://did:plc:abc/app.bsky.feed.post/3kabc", cid: "c" }),
      ...over,
    };
    const fn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: new Headers(init?.headers).get("authorization"), body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
      return replies[url.split(".").pop()!]!();
    }) as typeof fetch;
    return { calls, json, bluesky: createBlueskyPublisher({ handle: "ana.bsky.social", appPassword: "aaaa-bbbb-cccc-dddd", fetchFn: fn, baseUrl: "https://bsky.test" }) };
  }

  it("publica el texto con sus enlaces y una imagen sin datos privados", async () => {
    const { calls, bluesky } = fake();
    await expect(bluesky.publish({ text: "Hola https://example.com", image: { bytes: JPEG, contentType: "image/jpeg" } })).resolves.toEqual({
      externalId: "at://did:plc:abc/app.bsky.feed.post/3kabc",
      url: "https://bsky.app/profile/ana.bsky.social/post/3kabc",
    });
    expect(calls.map((c) => c.url.split("/xrpc/")[1])).toEqual(["com.atproto.server.createSession", "com.atproto.repo.uploadBlob", "com.atproto.repo.createRecord"]);
    expect(calls[0]?.body).toEqual({ identifier: "ana.bsky.social", password: "aaaa-bbbb-cccc-dddd" });
    expect(contains(calls[1]?.body as Uint8Array, "GPS-SECRETO")).toBe(false);
    expect(calls[2]?.auth).toBe("Bearer jwt");
    expect(calls[2]?.body).toMatchObject({
      repo: "did:plc:abc",
      collection: "app.bsky.feed.post",
      record: {
        text: "Hola https://example.com",
        createdAt: expect.stringMatching(/Z$/),
        facets: [{ index: { byteStart: 5, byteEnd: 24 } }],
        embed: { $type: "app.bsky.embed.images", images: [{ alt: "", aspectRatio: { width: 480, height: 640 } }] },
      },
    });
  });

  it("una contraseña rechazada se explica sin mostrarla y no publica", async () => {
    const { calls, json, bluesky } = fake({ createSession: () => json({ error: "AuthenticationRequired", message: "Invalid identifier or password" }, 401) });
    const error = String(await bluesky.publish({ text: "x" }).catch((e: unknown) => e));
    expect(error).toContain("Ajustes > Conexiones");
    expect(error).not.toContain("aaaa-bbbb");
    expect(calls).toHaveLength(1);
  });

  it("si se corta al publicar es incierto; si se corta antes, no salió", async () => {
    const cut = () => Promise.reject(new Error("fetch failed"));
    await expect(fake({ createRecord: cut }).bluesky.publish({ text: "x" })).rejects.toMatchObject({ name: "UncertainResultError" });
    await expect(fake({ createSession: cut }).bluesky.publish({ text: "x" })).rejects.not.toMatchObject({ name: "UncertainResultError" });
  });

  it("marca enlaces y hashtags en bytes, sin la puntuación, y no las menciones", () => {
    const text = "Año 🎉 mira https://example.com/ñ. (https://es.wikipedia.org/wiki/A_(b)) #español #2026 @ana.bsky.social a#no";
    const bytes = new TextEncoder().encode(text);
    const found = blueskyFacets(text).map((f) => new TextDecoder().decode(bytes.subarray(f.index.byteStart, f.index.byteEnd)));
    expect(found).toEqual(["https://example.com/ñ", "https://es.wikipedia.org/wiki/A_(b)", "#español"]);
  });
});
