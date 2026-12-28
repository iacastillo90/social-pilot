import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore, verifyAccessTicket } from "@social-pilot/core";

import { createApiServer, createVoiceSessionIssuer, VOICE_TICKET_TTL_MS, type VoiceSession } from "@social-pilot/api";

describe("voice session tickets", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-ticket-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("signs a short ticket with the voice token from the environment", async () => {
    const issue = createVoiceSessionIssuer({ VOICE_AUTH_TOKEN: "secreto-de-voz" }, dir, () => 1_000);
    const session = await issue();
    expect(session.path).toBe("/voice");
    expect(session.expiresAt).toBe(new Date(1_000 + VOICE_TICKET_TTL_MS).toISOString());
    expect(verifyAccessTicket("secreto-de-voz", session.ticket, 2_000)).toMatchObject({ sub: "voice-dashboard" });
    expect(verifyAccessTicket("otro", session.ticket, 2_000)).toBeUndefined();
    expect(verifyAccessTicket("secreto-de-voz", session.ticket, 1_000 + VOICE_TICKET_TTL_MS + 1)).toBeUndefined();
  });

  it("uses the same voice.token file the voice server generates", async () => {
    const session = await createVoiceSessionIssuer({}, dir)();
    const token = (await fs.readFile(path.join(dir, "voice.token"), "utf-8")).trim();
    expect(token.length).toBeGreaterThan(20);
    expect(verifyAccessTicket(token, session.ticket)).toBeDefined();
  });

  it("returns no ticket when voice auth is off", async () => {
    const session = await createVoiceSessionIssuer({ VOICE_AUTH: "off" }, dir)();
    expect(session.ticket).toBeNull();
    await expect(fs.stat(path.join(dir, "voice.token"))).rejects.toThrow();
  });

  it("serves POST /api/voice/session, and 501 when voice is not configured", async () => {
    const make = (voiceSessions?: () => Promise<VoiceSession>) =>
      createApiServer({
        approvalsStore: createApprovalsStore(dir),
        auditLog: createAuditLog(dir),
        quotaStore: new FileQuotaStore(dir, { publish_post: 5, message_reply: 5, profile_update: 5 }, "America/Santiago"),
        draftLog: createDraftLog(dir),
        voiceSessions,
      });
    for (const [server, status] of [
      [make(createVoiceSessionIssuer({ VOICE_AUTH_TOKEN: "t" }, dir)), 200],
      [make(), 501],
    ] as const) {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/voice/session`;
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      expect(res.status).toBe(status);
      if (status === 200) {
        const forged = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "x" });
        expect(forged.status).toBe(415);
      }
      if (status === 200) expect(await res.json()).toMatchObject({ path: "/voice", ticket: expect.stringMatching(/^v1\./) });
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
