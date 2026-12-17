/* eslint-disable @typescript-eslint/no-explicit-any -- respuestas JSON en tests */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, createSkillStore, FileQuotaStore } from "@social-pilot/core";

import { createApiServer, type ApiServer } from "@social-pilot/api";

const skill = (name: string, body = "Pasos de prueba.") => `---\nname: ${name}\ndescription: Para pedidos de prueba sobre viajes y vuelos.\n---\n${body}\n`;

describe("skill routes", () => {
  let dir: string;
  let server: ApiServer;
  let base: string;

  async function start(withSkills = true): Promise<void> {
    server = createApiServer({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
      draftLog: createDraftLog(dir),
      ...(withSkills ? { skills: createSkillStore({ storageDir: dir }) } : {}),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  }

  async function call(method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await fetch(`${base}${route}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: await res.json() };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "skills-api-"));
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("lista, crea, edita, apaga y borra", async () => {
    await start();
    const listed = await call("GET", "/skills");
    expect(listed.status).toBe(200);
    expect(listed.json.skills.map((s: any) => s.name)).toEqual(["planificar-semana", "post-linkedin", "resumen-del-dia"]);
    expect(listed.json.template).toContain("name: mi-habilidad");
    expect(listed.json.errors).toEqual([]);

    const created = await call("POST", "/skills", { markdown: skill("viajes") });
    expect(created).toMatchObject({ status: 201, json: { name: "viajes", source: "custom", enabled: true } });
    expect((await call("POST", "/skills", { markdown: skill("viajes") })).status).toBe(400);
    expect((await call("POST", "/skills", { markdown: "sin encabezado" })).json.error).toMatch(/encabezado/);
    expect((await call("POST", "/skills", { yaml: "x" })).status).toBe(400);

    const edited = await call("PUT", "/skills/viajes", { markdown: skill("viajes", "Otros pasos.") });
    expect(edited.json.markdown).toContain("Otros pasos.");
    expect((await call("PUT", "/skills/nada", { markdown: skill("nada") })).status).toBe(404);

    expect((await call("PATCH", "/skills/viajes", { enabled: false })).json.enabled).toBe(false);
    expect((await call("DELETE", "/skills/viajes")).status).toBe(200);
    expect((await call("DELETE", "/skills/viajes")).status).toBe(404);
  });

  it("las incluidas se reemplazan o se apagan, no se borran", async () => {
    await start();
    expect((await call("DELETE", "/skills/post-linkedin")).status).toBe(400);
    const replaced = await call("PUT", "/skills/post-linkedin", { markdown: skill("post-linkedin", "Mi versión.") });
    expect(replaced.json).toMatchObject({ source: "custom", overridesBuiltin: true });
    expect((await call("DELETE", "/skills/post-linkedin")).status).toBe(200);
    expect((await call("GET", "/skills")).json.skills.find((s: any) => s.name === "post-linkedin").source).toBe("builtin");
  });

  it("responde 501 sin habilidades configuradas", async () => {
    await start(false);
    expect((await call("GET", "/skills")).status).toBe(501);
  });
});
