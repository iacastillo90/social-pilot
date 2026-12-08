import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createPersonaStore } from "@social-pilot/core";

import { createToolHandlers } from "../src/index.js";

describe("linkedin_get_persona", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "persona-tool-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("gives the agent the curated profile without creating actions", async () => {
    const store = createPersonaStore(dir);
    await store.addInsight({ kind: "summary", text: "Ingeniero que construye agentes." });
    await store.setPlan({ topics: ["MCP"], tone: "cercano" });
    const handlers = createToolHandlers({ approvalsStore: createApprovalsStore(dir), auditLog: createAuditLog(dir), personaStore: store });

    const result = await handlers.linkedin_get_persona({});
    const out = result.structuredContent as { brief: string; plan: { topics: string[] }; insights: unknown[] };
    expect(out.brief).toContain("Resumen: Ingeniero que construye agentes.");
    expect(out.plan.topics).toEqual(["MCP"]);
    expect(out.insights).toHaveLength(1);
    expect(await createApprovalsStore(dir).list()).toEqual([]);
    expect(await createAuditLog(dir).readAll()).toEqual([]);
  });

  it("rejects unexpected arguments", async () => {
    const handlers = createToolHandlers({ approvalsStore: createApprovalsStore(dir), auditLog: createAuditLog(dir), personaStore: createPersonaStore(dir) });
    await expect(handlers.linkedin_get_persona({ confirm: true })).rejects.toThrow();
  });
});
