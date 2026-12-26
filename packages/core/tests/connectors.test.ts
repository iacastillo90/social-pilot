import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ActionService,
  assertConnectorAddress,
  connectorToolName,
  createApprovalsStore,
  createAuditLog,
  createConnectorStore,
  createCredentialsStore,
  defaultConnectorDecision,
  FileQuotaStore,
  splitConnectorToolName,
  summarizeConnectorCall,
  validateConnectorUrl,
  type ConnectorCallPayload,
  type ConnectorLookup,
} from "@social-pilot/core";

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "connectors-test-"));
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("validateConnectorUrl", () => {
  it("accepts https anywhere and http only inside the own network", () => {
    expect(validateConnectorUrl("https://mcp.example.com/mcp")).toBe("https://mcp.example.com/mcp");
    for (const ok of ["http://localhost:3001/mcp", "http://127.0.0.1/mcp", "http://10.0.0.5/mcp", "http://192.168.1.20:8080/mcp", "http://gmail-bridge:8000/mcp", "http://nas.local/mcp", "http://[::1]:3000/mcp"]) {
      expect(() => validateConnectorUrl(ok)).not.toThrow();
    }
    expect(() => validateConnectorUrl("http://mcp.example.com/mcp")).toThrow(/https/);
    expect(() => validateConnectorUrl("http://8.8.8.8/mcp")).toThrow(/https/);
  });

  it("rejects credentials in the URL, link-local and cloud metadata hosts and other schemes", () => {
    expect(() => validateConnectorUrl("https://user:pass@mcp.example.com")).toThrow(/token/);
    expect(() => validateConnectorUrl("http://169.254.169.254/latest")).toThrow(/no se puede/);
    expect(() => validateConnectorUrl("https://metadata.google.internal/")).toThrow(/no se puede/);
    expect(() => validateConnectorUrl("ftp://localhost/")).toThrow(/https/);
    expect(() => validateConnectorUrl("no es url")).toThrow(/válida/);
  });

  it("rejects link-local and metadata addresses hidden inside IPv6, by https too", () => {
    for (const bad of [
      "https://[::ffff:a9fe:a9fe]/mcp", // 169.254.169.254 mapeada
      "https://[::ffff:169.254.169.254]/mcp",
      "https://[64:ff9b::a9fe:a9fe]/mcp", // NAT64
      "https://[::ffff:0:a9fe:a9fe]/mcp", // traducida
      "https://[::a9fe:a9fe]/mcp", // compatible
      "https://[fe90::1]/mcp", // fe80::/10 no es solo fe80:
      "https://[febf::1]/mcp",
      "https://[fd00:ec2::254]/mcp", // metadatos de AWS por IPv6
      "https://100.100.100.200/mcp", // metadatos de Alibaba
      "https://2852039166/mcp", // 169.254.169.254 escrita como número
    ]) {
      expect(() => validateConnectorUrl(bad), bad).toThrow(/no se puede/);
    }
    // Una IPv6 de verdad pública sigue sirviendo por https.
    expect(() => validateConnectorUrl("https://[2606:4700::1111]/mcp")).not.toThrow();
  });
});

describe("assertConnectorAddress", () => {
  const resolvesTo =
    (...addresses: string[]): ConnectorLookup =>
    async () =>
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

  it("rejects a public name that resolves to an internal address (DNS rebinding)", async () => {
    for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1", "::ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "fd12::1"]) {
      await expect(assertConnectorAddress("https://mcp.example.com/mcp", resolvesTo("93.184.216.34", ip)), ip).rejects.toThrow(
        /mcp\.example\.com/,
      );
    }
    await expect(assertConnectorAddress("https://mcp.example.com/mcp", resolvesTo("93.184.216.34", "2606:4700::1111"))).resolves.toBeUndefined();
  });

  it("lets names of the own network resolve to the own network, but never to link-local or metadata", async () => {
    for (const url of ["http://gmail-bridge:8000/mcp", "http://nas.local/mcp", "http://localhost:3001/mcp", "https://casa.home.arpa/mcp"]) {
      await expect(assertConnectorAddress(url, resolvesTo("192.168.1.20", "::1")), url).resolves.toBeUndefined();
      await expect(assertConnectorAddress(url, resolvesTo("192.168.1.20", "169.254.169.254")), url).rejects.toThrow(/no se puede/);
      await expect(assertConnectorAddress(url, resolvesTo("::ffff:a9fe:a9fe")), url).rejects.toThrow(/no se puede/);
    }
  });

  it("does not resolve IP literals and still applies the URL rules", async () => {
    const lookup = async (): Promise<never> => {
      throw new Error("no debería resolver");
    };
    await expect(assertConnectorAddress("http://127.0.0.1:3000/mcp", lookup)).resolves.toBeUndefined();
    await expect(assertConnectorAddress("https://10.0.0.5/mcp", lookup)).resolves.toBeUndefined();
    await expect(assertConnectorAddress("https://[::ffff:a9fe:a9fe]/mcp", lookup)).rejects.toThrow(/no se puede/);
  });

  it("fails visibly when the name does not resolve", async () => {
    await expect(assertConnectorAddress("https://mcp.example.com/mcp", resolvesTo())).rejects.toThrow(/no se pudo resolver/i);
  });
});

describe("connector names and decisions", () => {
  it("prefixes remote tools with the connector id and splits them back", () => {
    expect(connectorToolName("gmail", "send_email")).toBe("gmail__send_email");
    expect(splitConnectorToolName("gmail__send_email")).toEqual({ connector: "gmail", tool: "send_email" });
    expect(splitConnectorToolName("gmail__a__b")).toEqual({ connector: "gmail", tool: "a__b" });
    expect(splitConnectorToolName("plan_add")).toBeUndefined();
    expect(splitConnectorToolName("Gmail__x")).toBeUndefined();
  });

  it("lets read-only tools run and sends every other tool to the queue by default", () => {
    expect(defaultConnectorDecision({ readOnlyHint: true })).toBe("allow");
    expect(defaultConnectorDecision({ readOnlyHint: false })).toBe("approve");
    expect(defaultConnectorDecision(undefined)).toBe("approve");
  });

  it("builds the approval summary from the tool and its arguments, cutting long values", () => {
    const summary = summarizeConnectorCall("Gmail", "send_email", { to: "ana@example.com", body: "x".repeat(400), cc: ["b@example.com"] });
    const lines = summary.split("\n");
    expect(lines[0]).toBe("Gmail · send_email");
    expect(lines).toContain("to: ana@example.com");
    expect(lines.find((l) => l.startsWith("body: "))!.length).toBe("body: ".length + 301);
    expect(lines).toContain('cc: ["b@example.com"]');
  });
});

describe("ConnectorStore", () => {
  it("creates, updates per-tool decisions and removes connectors", async () => {
    const store = createConnectorStore({ storageDir: dir, now: () => new Date("2026-12-17T12:00:00Z") });
    const created = await store.create({ id: "Gmail", name: " Gmail ", url: "http://gmail-bridge:8000/mcp" });
    expect(created).toMatchObject({ id: "gmail", name: "Gmail", enabled: true, tools: {} });
    await expect(store.create({ id: "gmail", name: "Otro", url: "https://x.example.com" })).rejects.toThrow(/Ya hay/);
    await expect(store.create({ id: "9bad", name: "Mal", url: "https://x.example.com" })).rejects.toThrow(/minúsculas/);
    await expect(store.create({ id: "email", name: "Correo falso", url: "https://x.example.com" })).rejects.toThrow(/reservado/);

    await store.update("gmail", { tools: { send_email: "deny" } });
    const updated = await store.update("gmail", { enabled: false, tools: { list_threads: "allow" } });
    expect(updated.tools).toEqual({ send_email: "deny", list_threads: "allow" });
    expect(updated.enabled).toBe(false);
    await expect(store.update("gmail", { url: "http://example.com" })).rejects.toThrow(/https/);

    expect(await createConnectorStore({ storageDir: dir }).list()).toHaveLength(1);
    await store.remove("gmail");
    expect(await store.list()).toEqual([]);
  });
});

describe("connector tokens", () => {
  it("keeps tokens encrypted, masks them and deletes them", async () => {
    const store = createCredentialsStore(dir, undefined);
    await store.setConnectorToken("gmail", "tok-secret-1234");
    const raw = await fs.readFile(path.join(dir, "credentials.enc.json"), "utf-8");
    expect(raw).not.toContain("tok-secret");
    expect(await createCredentialsStore(dir, undefined).connectorToken("gmail")).toBe("tok-secret-1234");
    expect(await store.maskedConnectorTokens()).toEqual({ gmail: { set: true, masked: "••••1234" } });
    await expect(store.setConnectorToken("gmail", "con espacio")).rejects.toThrow(/espacios/);
    await store.setConnectorToken("gmail", null);
    expect(await store.connectorToken("gmail")).toBeUndefined();
    expect(await store.maskedConnectorTokens()).toEqual({});
  });
});

describe("ActionService connector calls", () => {
  function makeService(run?: (payload: ConnectorCallPayload) => Promise<{ text: string }>) {
    const approvalsStore = createApprovalsStore(dir);
    const auditLog = createAuditLog(dir);
    const quotaStore = new FileQuotaStore(dir, { publish_post: 1 }, "America/Santiago");
    return { service: new ActionService({ approvalsStore, auditLog, quotaStore, executeConnectorCall: run }), auditLog, approvalsStore };
  }

  it("queues the call, runs it only after a human approves and keeps the result", async () => {
    const calls: ConnectorCallPayload[] = [];
    const { service, auditLog } = makeService(async (payload) => {
      calls.push(payload);
      return { text: "Correo enviado" };
    });
    const action = await service.queueConnectorCall({ connector: "gmail", connectorName: "Gmail", tool: "send_email", args: { to: "ana@example.com" } });
    expect(action).toMatchObject({ type: "connector_call", status: "pending" });
    expect((action.payload as ConnectorCallPayload).summary).toBe("Gmail · send_email\nto: ana@example.com");
    await expect(service.execute(action.id, "test")).rejects.toThrow(/human must approve/);
    expect(calls).toEqual([]);

    await service.approve(action.id, { by: "Iván", expectedHash: action.payloadHash });
    const done = await service.execute(action.id, "dashboard");
    expect(done.status).toBe("executed");
    expect(done.result).toEqual({ externalId: "gmail/send_email", text: "Correo enviado" });
    expect(calls).toHaveLength(1);
    expect((await auditLog.readAll()).map((e) => e.outcome)).toEqual(["pending", "approved", "executing", "executed"]);
  });

  it("marks the action failed when the connector fails and refuses to run without a connector runner", async () => {
    const failing = makeService(async () => {
      throw new Error("El servidor respondió 500");
    });
    const a = await failing.service.queueConnectorCall({ connector: "gmail", connectorName: "Gmail", tool: "send_email", args: {} });
    await failing.service.approve(a.id, { by: "Iván", expectedHash: a.payloadHash });
    await expect(failing.service.execute(a.id, "dashboard")).rejects.toThrow(/500/);
    expect((await failing.approvalsStore.get(a.id))?.status).toBe("failed");

    const none = makeService();
    const b = await none.service.queueConnectorCall({ connector: "gmail", connectorName: "Gmail", tool: "send_email", args: {} });
    await none.service.approve(b.id, { by: "Iván", expectedHash: b.payloadHash });
    await expect(none.service.execute(b.id, "dashboard")).rejects.toThrow(/no están disponibles/);
    expect((await none.service.executeDue()).executed).toEqual([]);
  });

  it("runs scheduled connector calls when their time comes", async () => {
    const { service } = makeService(async () => ({ text: "x".repeat(5000) }));
    const a = await service.queueConnectorCall({ connector: "cal", connectorName: "Calendar", tool: "create_event", args: { title: "Dentista" } });
    await service.approve(a.id, { by: "Iván", expectedHash: a.payloadHash, scheduledFor: new Date(Date.now() + 1000).toISOString() });
    expect((await service.executeDue(new Date(Date.now() + 5000))).executed).toEqual([a.id]);
  });
});
