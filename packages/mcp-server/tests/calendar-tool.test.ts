import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExternalCalendarSource } from "@social-pilot/adapters";
import { createApprovalsStore, createAuditLog } from "@social-pilot/core";

import { createInProcessToolProvider, type InProcessToolProvider } from "../src/index.js";

describe("calendar_external_list", () => {
  let dir: string;
  let tools: InProcessToolProvider | undefined;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "sp-cal-tool-"));
  });

  afterEach(async () => {
    await tools?.close();
    tools = undefined;
    await fs.rm(dir, { recursive: true, force: true });
  });

  const make = (externalCalendar?: ExternalCalendarSource) =>
    (tools = createInProcessToolProvider({
      approvalsStore: createApprovalsStore(dir),
      auditLog: createAuditLog(dir),
      ...(externalCalendar ? { externalCalendar } : {}),
    }));

  it("no aparece si no hay calendario configurado", async () => {
    expect((await make().listTools()).map((t) => t.name)).not.toContain("calendar_external_list");
  });

  it("es de solo lectura y de mundo abierto, y lista el rango pedido", async () => {
    const listEvents = vi.fn(async () => [{ calendar: "Personal", uid: "u1", title: "Dentista", start: "2026-12-28T13:00:00Z", allDay: false }]);
    const t = make({ listEvents });
    const tool = (await t.listTools()).find((x) => x.name === "calendar_external_list");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
    const out = JSON.parse(await t.callTool("calendar_external_list", { from: "2026-12-26", to: "2027-01-02" })) as { count: number };
    expect(out.count).toBe(1);
    const [[range]] = listEvents.mock.calls as unknown as [[{ from: Date; to: Date }]];
    expect(range.to > range.from).toBe(true);
  });

  it("rechaza rangos al revés o de más de dos meses", async () => {
    const t = make({ listEvents: async () => [] });
    await expect(t.callTool("calendar_external_list", { from: "2027-01-02", to: "2026-12-26" })).rejects.toThrow(/después/);
    await expect(t.callTool("calendar_external_list", { from: "2026-01-01", to: "2026-12-31" })).rejects.toThrow(/62 días/);
  });
});
