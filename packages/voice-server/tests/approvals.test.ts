import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ActionService, createApprovalsStore, createAuditLog, FileQuotaStore } from "@social-pilot/core";
import { describe, expect, it, vi } from "vitest";

import { approvalPrompt, createDeviceApprovals, describePending } from "../src/approvals.js";

const base = { payloadHash: "h", status: "pending" as const };

function action(id: string, createdAt: string, expiresAt: string, text = "Hola") {
  return { ...base, id, type: "publish_post" as const, payload: { text }, createdAt, expiresAt };
}

describe("aprobación desde el dispositivo", () => {
  it("resume la acción para decirla en voz alta", () => {
    expect(describePending({ type: "publish_post", payload: { text: "  Lanzamos   hoy " } })).toBe("una publicación: Lanzamos hoy");
    expect(describePending({ type: "profile_update", payload: { network: "LinkedIn" } })).toBe("un cambio de perfil en LinkedIn");
    expect(describePending({ type: "publish_post", payload: { text: "Hola", network: "tiktok" } })).toBe("una publicación en TikTok: Hola");
    expect(describePending({ type: "connector_call", payload: { summary: "Calendario · create_event\ntitle: Dentista" } })).toBe(
      "una acción de Calendario · create_event; title: Dentista",
    );
    expect(describePending({ type: "connector_call", payload: {} })).toBe("una acción de un conector");
    expect(describePending({ type: "send_message", payload: { text: "Llego tarde", network: "whatsapp", to: "56912345678" } })).toBe(
      "un mensaje de WhatsApp: Llego tarde",
    );
    const long = describePending({ type: "publish_post", payload: { text: "a".repeat(400) } });
    expect(long.length).toBeLessThan(300);
    expect(long.endsWith("…")).toBe(true);
  });

  it("aclara qué hace el botón; para WhatsApp la frase no cambia", () => {
    expect(approvalPrompt({ type: "connector_call", summary: "una acción de Calendario" }, 2)).toBe(
      "Para aprobar, una acción de Calendario. Hay 2 esperando. Mantené apretado Aprobar para aprobarla y ejecutarla ahora, o Rechazar para descartarla.",
    );
    expect(approvalPrompt({ type: "send_message", summary: "un mensaje de WhatsApp: Hola" }, 1)).toBe(
      "Para aprobar, un mensaje de WhatsApp: Hola. Mantené apretado Aprobar para aprobarla o Rechazar para descartarla.",
    );
  });

  it("con la cola real: pide ejecutar sin credenciales y cuenta el resultado solo a su equipo", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-approvals-"));
    try {
      const approvalsStore = createApprovalsStore(dir);
      const deps = { approvalsStore, auditLog: createAuditLog(dir), quotaStore: new FileQuotaStore(dir, {}, "UTC") };
      const service = new ActionService(deps);
      const devices = { list: async () => [{ id: "dev_1", name: "Living", tokenHint: "abcd", createdAt: "" }] };
      const approvals = createDeviceApprovals({ approvalsStore, service, devices });
      const post = await service.draftPost({ text: "Hola", visibility: "PUBLIC", network: "facebook" });
      await approvals.decide(post.id, "approve", post.payloadHash, "dev_1");
      expect(await approvals.outcomes!("dev_1")).toEqual([]);

      const api = new ActionService({ ...deps, resolveNetworkPublisher: async () => ({ publish: async () => ({ externalId: "1" }) }) });
      await api.executeRequested(post.id);
      expect(await approvals.outcomes!("dev_2")).toEqual([]);
      expect(await approvals.outcomes!("dev_1")).toEqual([{ id: post.id, status: "executed", text: "Listo: se publicó en Facebook." }]);
      await approvals.reported!(post.id);
      expect(await approvals.outcomes!("dev_1")).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("muestra la pendiente más vieja que no venció y decide con el nombre del dispositivo", async () => {
    const now = () => new Date("2026-12-16T12:00:00Z");
    const list = vi.fn(async () => [
      action("nueva", "2026-12-16T11:00:00Z", "2026-12-17T00:00:00Z"),
      action("vencida", "2026-12-15T10:00:00Z", "2026-12-16T00:00:00Z"),
      action("vieja", "2026-12-16T09:00:00Z", "2026-12-17T00:00:00Z", "Primero"),
    ]);
    const approve = vi.fn(async (id: string) => ({ ...action(id, "", ""), status: "approved" as const }));
    const reject = vi.fn(async (id: string) => ({ ...action(id, "", ""), status: "rejected" as const }));
    const approvals = createDeviceApprovals({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dobles de prueba mínimos
      approvalsStore: { list } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dobles de prueba mínimos
      service: { approve, reject } as any,
      devices: { list: async () => [{ id: "dev_1", name: "Escritorio", tokenHint: "abcd", createdAt: "" }] },
      now,
    });

    const snapshot = await approvals.next();
    expect(snapshot.count).toBe(2);
    expect(snapshot.action).toMatchObject({ id: "vieja", summary: "una publicación: Primero", payloadHash: "h" });

    await expect(approvals.decide("vieja", "approve", "h", "dev_1")).resolves.toBe("approved");
    expect(approve).toHaveBeenCalledWith("vieja", { by: "Escritorio (dispositivo)", expectedHash: "h", execute: { channel: "voice", ref: "dev_1" } });
    await expect(approvals.decide("vieja", "reject", "h", "dev_1")).resolves.toBe("rejected");
    await expect(approvals.decide("vieja", "approve", "h", "dev_borrado")).rejects.toThrow("ya no está registrado");
  });
});
