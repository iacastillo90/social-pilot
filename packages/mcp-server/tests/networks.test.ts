import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createApprovalsStore, createAuditLog, createDraftLog, FileQuotaStore, type NetworkPublisher } from "@social-pilot/core";

import { createToolHandlers, TOOL_ANNOTATIONS, TOOL_CONTRACTS } from "../src/index.js";

describe("herramientas MCP para otras redes", () => {
  let dir: string;
  const sent: unknown[] = [];
  const whatsapp: NetworkPublisher = {
    async publish(payload) {
      sent.push(payload);
      return { externalId: "wamid.1" };
    },
  };

  function handlers() {
    const approvalsStore = createApprovalsStore(dir);
    const draftLog = createDraftLog(dir);
    return {
      approvalsStore,
      draftLog,
      tools: createToolHandlers({
        approvalsStore,
        auditLog: createAuditLog(dir),
        quotaStore: new FileQuotaStore(dir, {}, "America/Santiago"),
        draftLog,
        resolveNetworkPublisher: async (network) => (network === "whatsapp" ? whatsapp : undefined),
      }),
    };
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcp-networks-"));
    sent.length = 0;
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("social_draft_post deja la publicación pendiente con su red y no publica", async () => {
    const { tools, approvalsStore } = handlers();
    const result = await tools.social_draft_post({ network: "facebook", text: "Hola" });
    expect(result.structuredContent).toMatchObject({ network: "facebook", status: "pending", preview: "Hola" });
    const [action] = await approvalsStore.list();
    expect(action?.payload).toEqual({ text: "Hola", visibility: "PUBLIC", network: "facebook" });

    await expect(tools.social_draft_post({ network: "instagram", text: "sin imagen" })).rejects.toThrow("Instagram");

    const listed = await tools.linkedin_list_pending_actions({});
    expect((listed.structuredContent as { actions: { network: string }[] }).actions.map((a) => a.network)).toEqual(["facebook"]);
  });

  it("whatsapp_draft_message espera aprobación humana antes de enviar", async () => {
    const { tools, approvalsStore } = handlers();
    const result = await tools.whatsapp_draft_message({ to: "+56 9 1234 5678", text: "Hola" });
    const output = result.structuredContent as { actionId: string; to: string; status: string };
    expect(output).toMatchObject({ to: "56912345678", status: "pending" });

    await expect(tools.linkedin_execute_approved({ actionId: output.actionId })).rejects.toThrow("approve");
    expect(sent).toEqual([]);

    const action = await approvalsStore.get(output.actionId);
    await approvalsStore.approve(output.actionId, { by: "Iván", expectedHash: action?.payloadHash ?? "" });
    await tools.linkedin_execute_approved({ actionId: output.actionId });
    expect(sent).toEqual([{ network: "whatsapp", to: "56912345678", text: "Hola" }]);
  });

  it("whatsapp_prepare_message deja el texto listo sin acción, sin envío y sin inventar el número", async () => {
    const { tools, approvalsStore, draftLog } = handlers();
    const known = await tools.whatsapp_prepare_message({ to: "+56 9 1234 5678", contactName: "Juan", text: "Llego tarde" });
    expect(known.structuredContent).toMatchObject({ to: "56912345678", contactName: "Juan", preview: "Llego tarde", status: "ready" });
    expect(TOOL_CONTRACTS.whatsapp_prepare_message.output.safeParse(known.structuredContent).success).toBe(true);
    const unknown = await tools.whatsapp_prepare_message({ contactName: "Ana", text: "Hola" });
    expect(unknown.structuredContent).not.toHaveProperty("to");

    await expect(tools.whatsapp_prepare_message({ to: "no es un número", text: "Hola" })).rejects.toThrow("formato internacional");
    await expect(tools.whatsapp_prepare_message({ text: "Hola", confirm: true })).rejects.toThrow();
    await expect(tools.whatsapp_prepare_message({ text: "a".repeat(1501) })).rejects.toThrow();
    expect((await draftLog.list("whatsapp_link")).map((d) => d.draft)).toEqual(["Llego tarde", "Hola"]);
    expect(await approvalsStore.list()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("los borradores nuevos no son destructivos", () => {
    expect(TOOL_ANNOTATIONS.social_draft_post.destructiveHint).toBe(false);
    expect(TOOL_ANNOTATIONS.whatsapp_draft_message.destructiveHint).toBe(false);
  });
});
