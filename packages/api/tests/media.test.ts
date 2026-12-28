/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, createProfileStore, FileQuotaStore } from "@social-pilot/core";

import type { PostImage, PostPayload, PostPublisher } from "@social-pilot/core";

import {
  createApiServer,
  createMediaStore,
  CvExtractionError,
  extractCvText,
  withMediaImages,
  type MinioLike,
} from "@social-pilot/api";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const json = async (r: Response | Promise<Response>): Promise<unknown> => (await r).json();

/** Cabecera que manda el dashboard en cada subida. */
const CLIENT = { "X-Social-Pilot-Client": "test" };

describe("Media & Profile API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let mediaStore: ReturnType<typeof createMediaStore>;
  let profileStore: ReturnType<typeof createProfileStore>;

  async function start(authToken?: string, publisher?: PostPublisher) {
    mediaStore = createMediaStore({ storageDir: dir, env: {} });
    profileStore = createProfileStore(dir);
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      mediaStore,
      profileStore,
      cvExtractors: {
        async docx(buffer) {
          return `Extraído DOCX (${buffer.length} bytes)`;
        },
        async pdf(buffer) {
          return `Extraído PDF (${buffer.length} bytes)`;
        },
      },
      authToken,
      ...(publisher ? { publisher } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "media-test-"));
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("uploads a file via multipart form-data, lists it, reads raw bytes, and deletes it", async () => {
    await start();

    const form = new FormData();
    form.set("kind", "cv");
    const content = "Iván Castillo\nData Engineer\n\nResumen\nExperto en datos.\n\nHabilidades\nPython, SQL";
    form.set("file", new File([content], "ivan-cv.txt", { type: "text/plain" }));

    const uploadRes = await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: form });
    expect(uploadRes.status).toBe(201);
    const asset = (await uploadRes.json()) as { id: string; kind: string; filename: string; contentType: string; backend: string };
    expect(asset).toMatchObject({
      kind: "cv",
      filename: "ivan-cv.txt",
      contentType: "text/plain",
      backend: "file",
    });

    const listRes = await fetch(`${base}/media?kind=cv`);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { assets: { id: string }[]; mode: string };
    expect(list.assets).toHaveLength(1);
    expect(list.assets[0]!.id).toBe(asset.id);

    const getRes = await fetch(`${base}/media/${asset.id}`);
    expect(getRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getRes.headers.get("content-security-policy")).toMatch(/^sandbox/);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("content-type")).toContain("text/plain");
    expect(await getRes.text()).toBe(content);

    const delRes = await fetch(`${base}/media/${asset.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    const missingRes = await fetch(`${base}/media/${asset.id}`);
    expect(missingRes.status).toBe(404);
  });

  it("validates content type and magic signatures on upload", async () => {
    await start();

    const badKind = new FormData();
    badKind.set("kind", "invalid");
    badKind.set("file", new File(["test"], "test.txt", { type: "text/plain" }));
    expect((await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: badKind })).status).toBe(400);

    const fakePdf = new FormData();
    fakePdf.set("kind", "cv");
    fakePdf.set("file", new File(["not a pdf"], "fake.pdf", { type: "application/pdf" }));
    expect((await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: fakePdf })).status).toBe(400);
  });

  it("imports a uploaded CV into the profile and produces suggestions", async () => {
    await start();

    const cvText = "Iván Castillo\nSenior Architect\n\nResumen\nEspecialista en IA.\n\nHabilidades\nTypeScript, Python, Docker";
    const form = new FormData();
    form.set("kind", "cv");
    form.set("file", new File([cvText], "cv.txt", { type: "text/plain" }));
    const asset = (await json(fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: form }))) as { id: string; kind: string };

    await fetch(`${base}/profile/desired`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        headline: "Principal AI Architect",
        skills: "TypeScript, Python, Docker, Kubernetes",
      }),
    });

    const importRes = await fetch(`${base}/profile/cv/${asset.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(importRes.status).toBe(200);
    const body = (await importRes.json()) as { filled: string[]; profile: { name: { value: string } }; suggestions: { field: string }[] };
    expect(body.filled).toContain("name");
    expect(body.profile.name.value).toBe("Iván Castillo");
    expect(body.suggestions.map((s: { field: string }) => s.field).sort()).toEqual(["about", "headline", "skills"]);
  });

  it("allows updating current profile and desired profile manually", async () => {
    await start();

    const putRes = await fetch(`${base}/profile`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Iván Castillo", headline: "Software Architect" }),
    });
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as { profile: { name: { value: string; source: string } } };
    expect(updated.profile.name).toMatchObject({ value: "Iván Castillo", source: "manual" });

    const getRes = await fetch(`${base}/profile`);
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as { profile: { headline: { value: string } } };
    expect(getBody.profile.headline.value).toBe("Software Architect");
  });

  it("requires dashboard token when authentication is enabled", async () => {
    await start("super-secret");

    const form = new FormData();
    form.set("kind", "cv");
    form.set("file", new File(["test"], "test.txt", { type: "text/plain" }));

    expect((await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: form })).status).toBe(401);
    expect((await fetch(`${base}/profile`)).status).toBe(401);

    const authedGet = await fetch(`${base}/profile`, { headers: { Authorization: "Bearer super-secret" } });
    expect(authedGet.status).toBe(200);
  });

  it("rejects uploads without the client header, as a cross-site form would send them", async () => {
    await start();

    const form = new FormData();
    form.set("kind", "cv");
    form.set("file", new File(["test"], "test.txt", { type: "text/plain" }));

    const res = await fetch(`${base}/media`, { method: "POST", body: form });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/x-social-pilot-client/);
    expect(((await (await fetch(`${base}/media`)).json()) as { assets: unknown[] }).assets).toHaveLength(0);
  });
  it("publishes a post with an uploaded PNG: the publisher receives the image bytes", async () => {
    const calls: Array<PostPayload & { image?: PostImage }> = [];
    await start(undefined, {
      async publishPost(input) {
        calls.push(input);
        return { postUrn: "urn:li:share:with-image" };
      },
    });

    const form = new FormData();
    form.set("kind", "post_image");
    form.set("file", new File([PNG_1X1], "chart.png", { type: "image/png" }));
    const uploadRes = await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: form });
    expect(uploadRes.status).toBe(201);
    const asset = (await uploadRes.json()) as { id: string; backend: string };
    expect(asset.backend).toBe("file");

    const draftRes = await fetch(`${base}/posts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Con imagen", visibility: "PUBLIC", imageMediaId: asset.id }),
    });
    expect(draftRes.status).toBe(201);
    const action = (await draftRes.json()) as { id: string; payloadHash: string; payload: { imageMediaId?: string } };
    expect(action.payload.imageMediaId).toBe(asset.id);

    const approve = await fetch(`${base}/actions/${action.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payloadHash: action.payloadHash }),
    });
    expect(approve.status).toBe(200);

    const execute = await fetch(`${base}/actions/${action.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(execute.status).toBe(200);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.image?.contentType).toBe("image/png");
    expect(Buffer.compare(Buffer.from(calls[0]!.image!.bytes), PNG_1X1)).toBe(0);
  });

  it("avisa al crear el borrador si la imagen pesa más de lo que admite la red", async () => {
    await start();
    const form = new FormData();
    form.set("kind", "post_image");
    form.set("file", new File([PNG_1X1, new Uint8Array(2_000_000)], "grande.png", { type: "image/png" }));
    const asset = (await json(fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: form }))) as { id: string };
    const draft = (network: string) =>
      fetch(`${base}/posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Hola", visibility: "PUBLIC", network, imageMediaId: asset.id }),
      });
    const refused = await draft("bluesky");
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("2 MB");
    expect((await draft("facebook")).status).toBe(201);
  });

  it("rejects drafts whose image is missing, of the wrong kind, or not publishable", async () => {
    await start();

    const cvForm = new FormData();
    cvForm.set("kind", "cv");
    cvForm.set("file", new File(["Iván\nHabilidades\nts"], "cv.txt", { type: "text/plain" }));
    const cv = (await json(fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: cvForm }))) as { id: string };

    const webpForm = new FormData();
    webpForm.set("kind", "post_image");
    webpForm.set("file", new File([Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBP", "binary")], "x.webp", { type: "image/webp" }));
    // webp no es un tipo publicable: se rechaza al subir.
    expect((await fetch(`${base}/media`, { method: "POST", headers: CLIENT, body: webpForm })).status).toBe(415);

    const draft = (imageMediaId: string) =>
      fetch(`${base}/posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "Hola", visibility: "PUBLIC", imageMediaId }),
      });

    expect((await draft("no-existe")).status).toBe(400);
    expect((await draft(cv.id)).status).toBe(400);
  });

  it("withMediaImages refuses non post_image assets and non publishable types", async () => {
    const baseStore = createMediaStore({ storageDir: dir, env: {} });
    const fakeStore = {
      ...baseStore,
      async read(id: string) {
        const kind = id.startsWith("cv") ? "cv" : "post_image";
        const contentType = id.startsWith("webp") ? "image/webp" : "image/png";
        return {
          asset: { id, kind: kind as "cv" | "post_image", filename: id, contentType, size: 3, sha256: "x", createdAt: "", backend: "file" as const },
          body: Buffer.from([1, 2, 3]),
        };
      },
    } as unknown as ReturnType<typeof createMediaStore>;
    const publisher: PostPublisher = { async publishPost() { return { postUrn: "urn:li:share:x" }; } };
    const wrapped = withMediaImages(publisher, fakeStore);

    await expect(wrapped.publishPost({ text: "x", visibility: "PUBLIC", imageMediaId: "cv1" })).rejects.toThrow(/not a post_image/);
    await expect(wrapped.publishPost({ text: "x", visibility: "PUBLIC", imageMediaId: "webp1" })).rejects.toThrow(/JPEG or PNG/);
    await expect(wrapped.publishPost({ text: "x", visibility: "PUBLIC" })).resolves.toEqual({ postUrn: "urn:li:share:x" });
  });

});

describe("MinioMediaStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "minio-test-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("interacts with MinIO operations via client interface", async () => {
    const objects = new Map<string, Buffer>();
    let bucketCreated = false;

    const mockClient: MinioLike = {
      async bucketExists() {
        return bucketCreated;
      },
      async makeBucket() {
        bucketCreated = true;
      },
      async putObject(_bucket, key, stream, _size, _meta) {
        const body = Buffer.isBuffer(stream) ? stream : Buffer.from(stream as string);
        objects.set(key, body);
        return { etag: "mock", versionId: null };
      },
      async getObject(_bucket, key) {
        const data = objects.get(key);
        if (!data) throw new Error("NoSuchKey");
        return Readable.from([data]) as any;
      },
      async removeObject(_bucket, key) {
        objects.delete(key);
      },
    };

    const store = createMediaStore({
      storageDir: dir,
      env: {
        MINIO_ENDPOINT: "localhost",
        MINIO_ACCESS_KEY: "minioadmin",
        MINIO_SECRET_KEY: "minioadmin",
      },
      minioClient: mockClient,
    });

    expect(store.mode).toBe("minio");

    const asset = await store.save({
      kind: "profile_photo",
      filename: "avatar.png",
      contentType: "image/png",
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
    });

    expect(asset.backend).toBe("minio");
    expect(objects.has(asset.id)).toBe(true);

    const read = await store.read(asset.id);
    expect(read.body.length).toBe(9);

    const removed = await store.remove(asset.id);
    expect(removed).toBe(true);
    expect(objects.has(asset.id)).toBe(false);
  });
});

describe("extractCvText", () => {
  it("dispatches DOCX and PDF to provided extractors", async () => {
    const mockExtractors = {
      async docx(b: Buffer) {
        return `Docx text: ${b.toString()}`;
      },
      async pdf(b: Buffer) {
        return `Pdf text: ${b.toString()}`;
      },
    };

    const pdfBuffer = Buffer.from("%PDF-1.4 hello");
    const pdfResult = await extractCvText(pdfBuffer, "application/pdf", mockExtractors);
    expect(pdfResult).toBe("Pdf text: %PDF-1.4 hello");

    const textBuffer = Buffer.from("Hola CV");
    const textResult = await extractCvText(textBuffer, "text/plain", mockExtractors);
    expect(textResult).toBe("Hola CV");
  });

  it("throws CvExtractionError on empty or unsupported files", async () => {
    await expect(extractCvText(Buffer.from(""), "text/plain")).rejects.toThrow(CvExtractionError);
    await expect(extractCvText(Buffer.from("abc"), "audio/mp3")).rejects.toThrow(CvExtractionError);
  });
});
