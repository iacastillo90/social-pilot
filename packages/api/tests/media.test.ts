/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, createProfileStore, FileQuotaStore } from "@social-pilot/core";

import {
  createApiServer,
  createMediaStore,
  CvExtractionError,
  extractCvText,
  type MinioLike,
} from "@social-pilot/api";

const json = async (r: Response | Promise<Response>): Promise<unknown> => (await r).json();

describe("Media & Profile API", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let mediaStore: ReturnType<typeof createMediaStore>;
  let profileStore: ReturnType<typeof createProfileStore>;

  async function start(authToken?: string) {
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

    const uploadRes = await fetch(`${base}/media`, { method: "POST", body: form });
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
    expect((await fetch(`${base}/media`, { method: "POST", body: badKind })).status).toBe(400);

    const fakePdf = new FormData();
    fakePdf.set("kind", "cv");
    fakePdf.set("file", new File(["not a pdf"], "fake.pdf", { type: "application/pdf" }));
    expect((await fetch(`${base}/media`, { method: "POST", body: fakePdf })).status).toBe(400);
  });

  it("imports a uploaded CV into the profile and produces suggestions", async () => {
    await start();

    const cvText = "Iván Castillo\nSenior Architect\n\nResumen\nEspecialista en IA.\n\nHabilidades\nTypeScript, Python, Docker";
    const form = new FormData();
    form.set("kind", "cv");
    form.set("file", new File([cvText], "cv.txt", { type: "text/plain" }));
    const asset = (await json(fetch(`${base}/media`, { method: "POST", body: form }))) as { id: string; kind: string };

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

    expect((await fetch(`${base}/media`, { method: "POST", body: form })).status).toBe(401);
    expect((await fetch(`${base}/profile`)).status).toBe(401);

    const authedGet = await fetch(`${base}/profile`, { headers: { Authorization: "Bearer super-secret" } });
    expect(authedGet.status).toBe(200);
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
