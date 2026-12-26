import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore, loadConfig } from "@social-pilot/core";

import { createToolHandlers, type Adapter, type ToolHandlers } from "../src/index.js";
import { FakeAdapter } from "@social-pilot/adapters";

type ToolInput = Record<string, unknown>;

describe("MCP Server", () => {
  let tempDir: string;
  let approvalsStore: ReturnType<typeof createApprovalsStore>;
  let auditLog: ReturnType<typeof createAuditLog>;

  beforeAll(() => {
    tempDir = path.join(os.tmpdir(), `mcp-server-test-${Date.now()}`);
    approvalsStore = createApprovalsStore(tempDir);
    auditLog = createAuditLog(tempDir);
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  function createTestHandlers(adapter?: Adapter): ToolHandlers {
    return createToolHandlers({
      approvalsStore,
      auditLog,
      quotaStore: new FileQuotaStore(tempDir, loadConfig().quota, "America/Santiago"),
      draftLog: createDraftLog(tempDir),
      adapter,
    });
  }

  describe("linkedin_draft_post", () => {
    it("creates a pending action and returns the expected output", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_draft_post({
        text: "Hello world",
        visibility: "PUBLIC",
      });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as {
        actionId: string;
        preview: string;
        payloadHash: string;
        expiresAt: string;
        status: string;
      };
      expect(typedResult.status).toBe("pending");
      expect(typedResult.preview).toBe("Hello world");
      expect(typedResult.payloadHash).toBe("aad5b852ef2d0ab8506d1bc2d6fb8b8083e39801de4381de2b495851df6abd9a");
      expect(typedResult.actionId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("rejects unknown fields like 'confirm'", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_draft_post({
          text: "Hello world",
          visibility: "PUBLIC",
          confirm: true,
        } as ToolInput),
      ).rejects.toThrow();
    });

    it("rejects empty text", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_draft_post({
          text: "",
          visibility: "PUBLIC",
        }),
      ).rejects.toThrow();
    });

    it("rejects text longer than 3000 characters", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_draft_post({
          text: "x".repeat(3001),
          visibility: "PUBLIC",
        }),
      ).rejects.toThrow();
    });
  });

  describe("linkedin_execute_approved", () => {
    it("fails when action is pending (not approved)", async () => {
      const handlers = createTestHandlers();

      const draftResult = await handlers.linkedin_draft_post({
        text: "Hello world",
        visibility: "PUBLIC",
      });

      const { actionId } = draftResult.structuredContent as { actionId: string };

      await expect(handlers.linkedin_execute_approved({ actionId })).rejects.toThrow(
        'Cannot execute action: action is in "pending" status',
      );
    });

    it("rejects unknown fields like 'confirm'", async () => {
      const handlers = createTestHandlers({
        publishPost: async () => ({ postUrn: "urn:li:share:test" }),
      } as Adapter);

      await expect(
        handlers.linkedin_execute_approved({
          actionId: "test-id",
          confirm: true,
        } as ToolInput),
      ).rejects.toThrow();
    });

    it("throws error when no adapter is configured", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_draft_post({
        text: "Hello world",
        visibility: "PUBLIC",
      });

      await expect(
        handlers.linkedin_execute_approved({ actionId: "pending-id" }),
      ).rejects.toThrow("Action not found");
    });
  });

  describe("linkedin_draft_message_reply", () => {
    it("returns draft with warm tone", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_draft_message_reply({
        threadId: "thread-123",
        message: "Thanks for connecting!",
        tone: "warm",
      });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { draft: string; note: string };
      expect(typedResult.draft).toContain("¡Hola!");
      expect(typedResult.draft).not.toMatch(/Hi there|Best regards/);
      expect(typedResult.note).toBe("This is a draft. The human must apply it to LinkedIn manually.");
    });

    it("returns draft with direct tone", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_draft_message_reply({
        threadId: "thread-123",
        message: "Thanks for connecting!",
        tone: "direct",
      });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { draft: string; note: string };
      expect(typedResult.draft).toBe("Thanks for connecting!");
    });

    it("rejects unknown fields like 'confirm'", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_draft_message_reply({
          threadId: "thread-123",
          message: "Thanks",
          confirm: true,
        } as ToolInput),
      ).rejects.toThrow();
    });
  });

  describe("linkedin_draft_profile_update", () => {
    it("returns draft for headline update", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_draft_profile_update({
        section: "headline",
        proposedText: "Software Engineer",
      });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { draft: string; note: string };
      expect(typedResult.draft).toBe("Software Engineer");
    });

    it("includes rationale when provided", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_draft_profile_update({
        section: "about",
        proposedText: "I am a developer.",
        rationale: "Updating my profile",
      });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { draft: string; note: string };
      expect(typedResult.draft).toContain("Rationale: Updating my profile");
    });

    it("rejects unknown fields like 'confirm'", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_draft_profile_update({
          section: "headline",
          proposedText: "Updated",
          confirm: true,
        } as ToolInput),
      ).rejects.toThrow();
    });
  });

  describe("linkedin_list_pending_actions", () => {
    it("returns empty array when no actions exist", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_list_pending_actions({});

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { actions: { actionId: string; type: string; status: string }[] };
      expect(typedResult.actions).toEqual([]);
    });

    it("lists all actions", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_draft_post({
        text: "Post 1",
        visibility: "PUBLIC",
      });

      await handlers.linkedin_draft_post({
        text: "Post 2",
        visibility: "CONNECTIONS",
      });

      const result = await handlers.linkedin_list_pending_actions({});

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { actions: { actionId: string; type: string; status: string }[] };
      expect(typedResult.actions).toHaveLength(2);
    });

    it("filters by status", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_draft_post({
        text: "Post 1",
        visibility: "PUBLIC",
      });

      const result = await handlers.linkedin_list_pending_actions({ status: "pending" });

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as { actions: { actionId: string; status: string }[] };
      expect(typedResult.actions).toHaveLength(1);
      expect(typedResult.actions[0]?.status).toBe("pending");
    });

    it("rejects unknown fields like 'confirm'", async () => {
      const handlers = createTestHandlers();

      await expect(
        handlers.linkedin_list_pending_actions({ confirm: true } as ToolInput),
      ).rejects.toThrow();
    });
  });

  describe("tools do not write state (read-only)", () => {
    it("linkedin_get_quota_status does not write actions", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_get_quota_status({});

      expect(await createAuditLog(tempDir).readAll()).toHaveLength(0);
    });

    it("linkedin_list_pending_actions does not write status changes", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_list_pending_actions({});

      const actionsFile = path.join(tempDir, "actions.json");
      const exists = (await fs.stat(actionsFile).catch(() => null)) !== null;
      expect(exists).toBe(false);
    });

    it("linkedin_draft_message_reply does not write state", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_draft_message_reply({
        threadId: "t1",
        message: "Hi",
      });

      const actionsFile = path.join(tempDir, "actions.json");
      const exists = (await fs.stat(actionsFile).catch(() => null)) !== null;
      expect(exists).toBe(false);
    });

    it("linkedin_draft_profile_update does not write state", async () => {
      const handlers = createTestHandlers();

      await handlers.linkedin_draft_profile_update({
        section: "headline",
        proposedText: "New headline",
      });

      const actionsFile = path.join(tempDir, "actions.json");
      const exists = (await fs.stat(actionsFile).catch(() => null)) !== null;
      expect(exists).toBe(false);
    });
  });

  describe("quota status", () => {
    it("returns correct quota status", async () => {
      const handlers = createTestHandlers();

      const result = await handlers.linkedin_get_quota_status({});

      expect(result).toBeDefined();
      const typedResult = result.structuredContent as {
        date: string;
        timezone: string;
        limits: Record<string, number>;
        used: Record<string, number>;
        remaining: Record<string, number>;
      };
      expect(typedResult.timezone).toBe("America/Santiago");
      expect(typedResult.limits.publish_post).toBe(5);
      expect(typedResult.used.publish_post).toBe(0);
    });
  });

  describe("end-to-end with FakeAdapter", () => {
    it("approved action publishes once and records audit with FakeAdapter", async () => {
      const fakeAdapter = new FakeAdapter();
      const handlers = createTestHandlers(fakeAdapter as Adapter);

      const draftResult = await handlers.linkedin_draft_post({
        text: "Hello from FakeAdapter",
        visibility: "PUBLIC",
      });

      const { actionId } = draftResult.structuredContent as { actionId: string };

      await approvalsStore.approve(actionId);

      const executeResult = await handlers.linkedin_execute_approved({ actionId });

      expect(executeResult.isError).toBeFalsy();
      const typedResult = executeResult.structuredContent as {
        actionId: string;
        status: string;
        result: { postUrn: string };
      };
      expect(typedResult.status).toBe("executed");
      expect(typedResult.result.postUrn).toBe("urn:li:share:fake-1");

      expect(fakeAdapter.calls).toHaveLength(1);
      expect(fakeAdapter.calls[0]).toEqual({
        text: "Hello from FakeAdapter",
        visibility: "PUBLIC",
      });

      const auditEvents = await auditLog.readAll();
      const publishAudit = auditEvents.find((e) => e.actionId === actionId);
      expect(publishAudit).toBeDefined();
      expect(publishAudit?.outcome).toBe("pending");

      const executeAudit = auditEvents.find((e) => e.actionId === actionId && e.outcome === "executed");
      expect(executeAudit).toBeDefined();
    });

    it("does not let a model publish early what the human approved for a later time", async () => {
      const fakeAdapter = new FakeAdapter();
      const handlers = createTestHandlers(fakeAdapter as Adapter);
      const { actionId } = (await handlers.linkedin_draft_post({ text: "Para mañana", visibility: "PUBLIC" })).structuredContent as {
        actionId: string;
      };
      await approvalsStore.approve(actionId, { scheduledFor: new Date(Date.now() + 3_600_000).toISOString() });

      await expect(handlers.linkedin_execute_approved({ actionId })).rejects.toThrow(/programada/);
      expect(fakeAdapter.calls).toHaveLength(0);
      expect((await approvalsStore.get(actionId))?.status).toBe("approved");
    });

    it("executed action cannot publish again", async () => {
      const fakeAdapter = new FakeAdapter();
      const handlers = createTestHandlers(fakeAdapter as Adapter);

      const draftResult = await handlers.linkedin_draft_post({
        text: "First post",
        visibility: "PUBLIC",
      });

      const { actionId } = draftResult.structuredContent as { actionId: string };
      await approvalsStore.approve(actionId);
      await handlers.linkedin_execute_approved({ actionId });

      expect(fakeAdapter.calls).toHaveLength(1);

      await expect(handlers.linkedin_execute_approved({ actionId })).rejects.toThrow(
        'Cannot execute action: action is in "executed" status',
      );
    });
  });
});