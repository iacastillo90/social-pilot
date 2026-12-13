/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeAdapter } from "@social-pilot/adapters";
import {
  createApprovalsStore,
  createAuditLog,
  createCredentialsStore,
  createDraftLog,
  createPersonaStore,
  createProfileStore,
  FileQuotaStore,
  type PersonaStore,
} from "@social-pilot/core";

import {
  assertPublicUrl,
  createApiServer,
  createLlmClient,
  parseJsonFromText,
  summarizeHtml,
  validateSynthesis,
  type LlmClient,
  type LlmRequest,
} from "@social-pilot/api";

const json = async (r: Response | Promise<Response>): Promise<any> => (await r).json();

const respond = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": typeof body === "string" ? "text/html" : "application/json", ...headers },
  });

/** Simula las APIs públicas: ninguna prueba sale a internet. */
function publicWeb(calls: string[]): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    calls.push(url);
    if (url === "https://api.github.com/users/octo-ivan") {
      return respond({ login: "octo-ivan", name: "Iván", bio: "Construyo agentes", location: "Santiago", html_url: "https://github.com/octo-ivan", public_repos: 3 });
    }
    if (url.startsWith("https://api.github.com/users/octo-ivan/repos")) {
      return respond([
        { name: "social-pilot", description: "Asistente con aprobación humana", language: "TypeScript", topics: ["mcp", "linkedin"], stargazers_count: 4 },
        { name: "fork-x", fork: true, language: "Go" },
      ]);
    }
    if (url.startsWith("https://dev.to/api/articles?username=ivan")) {
      return respond([{ title: "Agentes con MCP", description: "Cómo conecto herramientas", url: "https://dev.to/ivan/agentes", published_at: "2026-10-01T00:00:00Z", tag_list: ["mcp", "ai"] }]);
    }
    if (url === "https://ivan.example.com/") {
      return respond(
        '<html><head><title>Iván · Blog</title><meta name="description" content="Notas sobre IA y hardware">' +
          '<link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body><script>x()</script><h1>Hola</h1><p>Escribo sobre ESP32.</p></body></html>',
      );
    }
    if (url === "https://ivan.example.com/feed.xml") {
      return respond("<rss><channel><item><title>Mi asistente físico</title><pubDate>Mon, 01 Dec 2026</pubDate></item></channel></rss>", 200, {
        "content-type": "application/rss+xml",
      });
    }
    if (url === "https://broken.example.com/") return respond("nope", 500);
    return respond({}, 404);
  }) as typeof fetch;
}

class FakeLlm implements LlmClient {
  requests: LlmRequest[] = [];
  constructor(private readonly reply: (req: LlmRequest) => string) {}
  async complete(req: LlmRequest) {
    this.requests.push(req);
    return { text: this.reply(req), model: "fake-model" };
  }
}

describe("persona API (Fase 2)", () => {
  let dir: string;
  let base: string;
  let close: () => Promise<void>;
  let calls: string[];
  let personaStore: PersonaStore;
  let adapter: FakeAdapter;

  async function start(llm?: LlmClient, publishLimit = 5) {
    calls = [];
    adapter = new FakeAdapter();
    personaStore = createPersonaStore(dir);
    const server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, { publish_post: publishLimit, message_reply: 5, profile_update: 5 }, "America/Santiago"),
      draftLog: createDraftLog(dir),
      publisher: adapter,
      personaStore,
      profileStore: createProfileStore(dir),
      llm,
      fetchFn: publicWeb(calls),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  }

  const send = (method: string, url: string, body: unknown = {}) =>
    fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "persona-api-"));
  });

  afterEach(async () => {
    await close?.();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("refuses to research without consent and does not call the network", async () => {
    await start();
    await send("PUT", `${base}/persona/sources`, { github: "octo-ivan" });
    const res = await send("POST", `${base}/persona/research`);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(/confirma/);
    expect(calls).toEqual([]);
  });

  it("collects public findings with source and date, and reports sources that fail", async () => {
    await start();
    await send("PUT", `${base}/persona/sources`, {
      consent: true,
      github: "octo-ivan",
      devto: "ivan",
      urls: ["https://ivan.example.com/", "https://broken.example.com/"],
    });
    const data = await json(send("POST", `${base}/persona/research`));
    const sources = data.persona.findings.map((f: any) => f.source).sort();
    expect(sources).toEqual(["devto", "github", "github"]);
    const repos = data.persona.findings.find((f: any) => f.title === "Proyectos en GitHub");
    expect(repos.text).toContain("social-pilot [TypeScript]");
    expect(repos.text).not.toContain("fork-x");
    for (const f of data.persona.findings) expect(f.fetchedAt).toMatch(/^\d{4}-/);
    // Una de las dos URLs falló: se informa y no se pisan los hallazgos web anteriores.
    expect(data.errors).toEqual([expect.objectContaining({ source: "website", target: "https://broken.example.com/" })]);

    await send("PUT", `${base}/persona/sources`, { urls: ["https://ivan.example.com/"] });
    const second = await json(send("POST", `${base}/persona/research`));
    const web = second.persona.findings.filter((f: any) => f.source === "website");
    expect(web.map((f: any) => f.title)).toEqual(["Iván · Blog", "Últimas publicaciones en ivan.example.com"]);
    expect(web[1].text).toContain("Mi asistente físico");
    expect(second.errors).toEqual([]);
  });

  it("blocks private and local URLs", async () => {
    expect(() => assertPublicUrl("http://localhost:8787/api")).toThrow(/locales/);
    expect(() => assertPublicUrl("http://192.168.1.10/")).toThrow(/locales/);
    expect(() => assertPublicUrl("http://[::1]/")).toThrow(/locales/);
    expect(() => assertPublicUrl("file:///etc/passwd")).toThrow(/http/);
    expect(assertPublicUrl("https://ivan.example.com/").hostname).toBe("ivan.example.com");

    await start();
    const legacy = await json(send("POST", `${base}/profile/research`, { consent: true, urls: ["http://127.0.0.1:9000/minio"] }));
    expect(legacy.results[0].error).toMatch(/locales o privadas/);
    await send("PUT", `${base}/persona/sources`, { consent: true, urls: ["http://127.0.0.1:9000/minio"] });
    const data = await json(send("POST", `${base}/persona/research`));
    expect(data.errors[0].message).toMatch(/locales o privadas/);
    expect(calls).toEqual([]);
  });

  it("keeps manual notes (e.g. text pasted from LinkedIn) and lets the user delete them", async () => {
    await start();
    const created = await json(send("POST", `${base}/persona/findings`, { title: "Extracto de LinkedIn", text: "Lidero el equipo de datos" }));
    expect(created.persona.findings[0]).toMatchObject({ source: "manual", title: "Extracto de LinkedIn" });
    const removed = await json(send("DELETE", `${base}/persona/findings/${created.persona.findings[0].id}`));
    expect(removed.persona.findings).toEqual([]);
    expect((await send("DELETE", `${base}/persona/findings/f_nope`)).status).toBe(404);
  });

  it("synthesizes the formal profile with the LLM and drops items without a real source", async () => {
    const llm = new FakeLlm(() =>
      "```json\n" +
      JSON.stringify({
        items: [
          { kind: "summary", text: "Construyo agentes con aprobación humana.", sources: ["cv"] },
          { kind: "skill", text: "TypeScript", sources: ["cv", "f_inventado"] },
          { kind: "achievement", text: "Premio Nobel", sources: [] },
          { kind: "experience", text: "CEO de Acme", sources: ["f_inventado"] },
          { kind: "desconocido", text: "x", sources: ["cv"] },
        ],
      }) +
      "\n```",
    );
    await start(llm);
    expect((await send("POST", `${base}/persona/synthesize`)).status).toBe(400);

    await personaStore.setCv({ text: "Iván Castillo\nIngeniero de software\nHabilidades: TypeScript", filename: "cv.pdf" });
    const data = await json(send("POST", `${base}/persona/synthesize`));
    expect(data.added).toBe(2);
    expect(data.discarded).toBe(3);
    expect(data.persona.insights.map((i: any) => [i.kind, i.text, i.sources])).toEqual([
      ["summary", "Construyo agentes con aprobación humana.", ["cv"]],
      ["skill", "TypeScript", ["cv"]],
    ]);
    expect(data.persona.synthesis.model).toBe("fake-model");
    expect(data.persona.cv).toEqual(expect.objectContaining({ filename: "cv.pdf" }));
    expect(data.persona.cv.text).toBeUndefined();
    expect(llm.requests[0]!.prompt).toContain('Fuente "cv"');
  });

  it("lets the human correct and delete each profile item", async () => {
    await start();
    const added = await json(send("POST", `${base}/persona/insights`, { kind: "topic", text: "IA aplicada" }));
    const id = added.persona.insights[0].id;
    const edited = await json(send("PUT", `${base}/persona/insights/${id}`, { text: "IA aplicada a hardware" }));
    expect(edited.persona.insights[0]).toMatchObject({ text: "IA aplicada a hardware", origin: "manual" });
    expect((await send("POST", `${base}/persona/insights`, { kind: "nope", text: "x" })).status).toBe(400);
    const removed = await json(send("DELETE", `${base}/persona/insights/${id}`));
    expect(removed.persona.insights).toEqual([]);
  });

  it("generates drafts from the editorial plan into the approval queue, never published", async () => {
    const llm = new FakeLlm(() =>
      JSON.stringify({
        posts: [
          { topic: "MCP", text: "Esta semana conecté mi asistente a un servidor MCP con aprobación humana." },
          { topic: "ESP32", text: "Estoy armando un asistente físico con un ESP32-S3." },
          { topic: "extra", text: "Este no cabe en el cupo." },
        ],
      }),
    );
    await start(llm, 2);
    await send("POST", `${base}/persona/insights`, { kind: "topic", text: "Agentes" });
    await send("PUT", `${base}/persona/plan`, { topics: ["MCP", "ESP32"], postsPerWeek: 3, tone: "cercano y técnico" });

    const res = await send("POST", `${base}/persona/drafts`, { count: 5 });
    expect(res.status).toBe(201);
    const data = await json(res);
    expect(data.created).toHaveLength(2);
    for (const action of data.created) expect(action.status).toBe("pending");
    expect(adapter.calls).toHaveLength(0);
    expect(llm.requests[0]!.prompt).toContain("Escribe 2 borrador(es)");
    expect(llm.requests[0]!.prompt).toContain("Tono deseado: cercano y técnico");

    const actions = await json(fetch(`${base}/actions?status=pending`));
    expect(actions.actions).toHaveLength(2);

  });

  it("does not call the LLM when the daily publishing quota is exhausted", async () => {
    const llm = new FakeLlm(() => JSON.stringify({ posts: [{ text: "x" }] }));
    await start(llm, 0);
    await send("POST", `${base}/persona/insights`, { kind: "topic", text: "Agentes" });
    const blocked = await send("POST", `${base}/persona/drafts`, { count: 1 });
    expect(blocked.status).toBe(429);
    expect(llm.requests).toHaveLength(0);
  });

  it("stores the CV text when a CV is imported so the synthesis can use it", async () => {
    await start();
    expect((await json(fetch(`${base}/persona`))).persona.cv).toBeNull();
    await personaStore.setCv({ text: "texto", filename: "cv.txt" });
    expect((await json(send("DELETE", `${base}/persona/cv`))).persona.cv).toBeNull();
  });
});

describe("LLM client", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "llm-test-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("speaks the OpenAI protocol for FreeLLMAPI and compatible providers", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "freellmapi", baseUrl: "https://llm.test/v1", model: "free-model", apiKey: "freellmapi-test-key" });
    const seen: { url: string; body: any; headers: any }[] = [];
    const llm = createLlmClient({
      credentials,
      fetchFn: (async (url: string, init: RequestInit) => {
        seen.push({ url, body: JSON.parse(String(init.body)), headers: init.headers });
        return respond({ model: "free-model", choices: [{ message: { content: "hola" } }] });
      }) as unknown as typeof fetch,
    });
    const out = await llm.complete({ system: "S", prompt: "P" });
    expect(out).toEqual({ text: "hola", model: "free-model" });
    expect(seen[0]!.url).toBe("https://llm.test/v1/chat/completions");
    expect(seen[0]!.body.messages).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "P" },
    ]);
    expect(seen[0]!.headers.Authorization).toBe("Bearer freellmapi-test-key");
  });

  it("speaks the Anthropic protocol and never leaks the key in errors", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    await credentials.updateLlm({ provider: "anthropic", model: "claude-test", apiKey: "sk-ant-secret-123456" });
    const seen: { url: string; headers: any; body: any }[] = [];
    let fail = false;
    const llm = createLlmClient({
      credentials,
      fetchFn: (async (url: string, init: RequestInit) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(String(init.body)) });
        if (fail) return respond({ error: { message: "invalid x-api-key" } }, 401);
        return respond({ model: "claude-test", content: [{ type: "text", text: "listo" }] });
      }) as unknown as typeof fetch,
    });
    expect((await llm.complete({ system: "S", prompt: "P" })).text).toBe("listo");
    expect(seen[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen[0]!.headers["x-api-key"]).toBe("sk-ant-secret-123456");
    expect(seen[0]!.body.system).toBe("S");

    fail = true;
    const error = await llm.complete({ system: "S", prompt: "P" }).catch((e: Error) => e);
    expect((error as Error).message).toMatch(/401/);
    expect((error as Error).message).not.toContain("sk-ant-secret");
  });

  it("asks for configuration when the model is missing", async () => {
    const credentials = createCredentialsStore(dir, "test-key");
    const llm = createLlmClient({ credentials, fetchFn: (async () => respond({})) as unknown as typeof fetch });
    await expect(llm.complete({ system: "S", prompt: "P" })).rejects.toThrow(/Ajustes/);
    await credentials.updateLlm({ provider: "openai" });
    await expect(llm.complete({ system: "S", prompt: "P" })).rejects.toThrow(/modelo/);
  });
});

describe("parsing helpers", () => {
  it("extracts JSON from fenced or chatty LLM output", () => {
    expect(parseJsonFromText('Aquí va:\n```json\n{"a": [1, 2,],}\n```')).toEqual({ a: [1, 2] });
    expect(parseJsonFromText('{"ok": true} gracias')).toEqual({ ok: true });
    expect(() => parseJsonFromText("sin json")).toThrow(/JSON/);
  });

  it("summarizes a page without scripts and finds its feed", () => {
    const out = summarizeHtml('<title>Hola &amp; chao</title><script>alert(1)</script><h2>Proyectos</h2><link type="application/atom+xml" href="/atom">');
    expect(out.title).toBe("Hola & chao");
    expect(out.text).toContain("Secciones: Proyectos");
    expect(out.text).not.toContain("alert");
    expect(out.feed).toBe("/atom");
  });

  it("caps items per kind when validating a synthesis", () => {
    const persona = { cv: { text: "x", filename: "cv", importedAt: "" }, findings: [] } as any;
    const items = validateSynthesis({ items: [1, 2, 3].map((n) => ({ kind: "summary", text: `r${n}`, sources: ["cv"] })) }, persona);
    expect(items).toHaveLength(1);
  });
});
