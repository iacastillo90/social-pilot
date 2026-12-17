import { describe, expect, it, vi } from "vitest";

import { createDeviceApprovals, describePending } from "../src/approvals.js";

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
    expect(approve).toHaveBeenCalledWith("vieja", { by: "Escritorio (dispositivo)", expectedHash: "h" });
    await expect(approvals.decide("vieja", "reject", "h", "dev_1")).resolves.toBe("rejected");
    await expect(approvals.decide("vieja", "approve", "h", "dev_borrado")).rejects.toThrow("ya no está registrado");
  });
});
