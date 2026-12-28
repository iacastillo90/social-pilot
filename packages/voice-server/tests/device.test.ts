import { afterEach, describe, expect, it, vi } from "vitest";

import { createVoiceServer, type RespondOptions, type VoiceServer, type VoiceServerConfig } from "../src/server.js";
import { TestClient, type Msg } from "./client.js";

const PORT = 18769;
const URL = `ws://127.0.0.1:${PORT}`;

describe("VoiceServer: herramientas del equipo y recordatorios sin conexión", () => {
  let server: VoiceServer;

  afterEach(async () => {
    if (server) await server.stop();
  });

  async function start(config: Omit<VoiceServerConfig, "port">): Promise<void> {
    server = createVoiceServer({ port: PORT, authToken: "secret", processAudio: async () => "bajá el volumen", ...config });
    await server.start();
  }

  async function device(extra: Record<string, unknown> = {}): Promise<{ client: TestClient; first: Msg[] }> {
    const client = await TestClient.connect(undefined, URL);
    client.send({ type: "auth", token: "secret", deviceId: "esp32-01", protocol: 1, ...extra });
    const first = await client.until("state");
    expect(first[0]).toMatchObject({ type: "auth_ok", features: expect.arrayContaining(["device", "reminders"]) });
    return { client, first };
  }

  function pushToTalk(client: TestClient): void {
    client.send({ type: "audio_start", sampleRate: 16000, format: "pcm16" });
    client.sendBinary(Buffer.alloc(3200, 1));
    client.send({ type: "audio_end" });
  }

  it("el modelo ve solo las herramientas que el equipo declaró y cada llamada es una orden al equipo", async () => {
    let seen: string[] = [];
    await start({
      respond: async (_text, _session, options: RespondOptions) => {
        seen = (await options.tools?.listTools())?.map((t) => t.name) ?? [];
        return (await options.tools?.callTool("device_set_volume", { level: 130 })) ?? "sin herramientas";
      },
    });
    const { client } = await device({ capabilities: ["volume", "display", "inventada", 7] });
    pushToTalk(client);

    const command = (await client.until("device_command")).at(-1);
    expect(command).toMatchObject({ type: "device_command", name: "set_volume", args: { level: 100 } });
    client.send({ type: "device_result", id: command?.id, ok: true, result: { volume: 100 } });

    const reply = (await client.until("response_text")).at(-1);
    expect(reply?.text).toBe('{"volume":100}');
    expect(seen).toEqual(["device_set_volume", "device_status"]);
    client.close();
  });

  it("un error del equipo o una orden sin respuesta vuelven como error de la herramienta", async () => {
    const outcomes: string[] = [];
    await start({
      deviceCommandTimeoutMs: 150,
      respond: async (_text, _session, { tools }) => {
        for (const level of [10, 20]) {
          await tools
            ?.callTool("device_set_brightness", { level })
            .then((r) => outcomes.push(r))
            .catch((e: Error) => outcomes.push(`error: ${e.message}`));
        }
        await tools?.callTool("device_set_brightness", { level: "mucho" }).catch((e: Error) => outcomes.push(`error: ${e.message}`));
        return "listo";
      },
    });
    const { client } = await device({ capabilities: ["brightness"] });
    pushToTalk(client);
    const first = (await client.until("device_command")).at(-1);
    client.send({ type: "device_result", id: first?.id, ok: false, error: "LED apagado" });
    await client.until("device_command"); // la segunda nunca se responde
    await client.until("response_text");
    // Una respuesta tardía no rompe nada.
    client.send({ type: "device_result", id: "otra", ok: true });
    expect(outcomes).toEqual(["error: LED apagado", "error: El equipo no respondió a tiempo.", "error: level debe ser un número de 0 a 100."]);
    client.close();
  });

  it("sin capacidades (o desde el dashboard) no hay herramientas del equipo", async () => {
    const respond = vi.fn(async (_text: string, _session: unknown, options: RespondOptions) => (options.tools ? "con" : "sin"));
    await start({ respond });
    const { client } = await device();
    pushToTalk(client);
    expect((await client.until("response_text")).at(-1)?.text).toBe("sin");
    client.close();
  });

  it("manda los próximos recordatorios al entrar y solo cuando cambian", async () => {
    let items = [
      { id: "rem_1@2026-12-17T13:00:00.000Z", text: "Tomar   agua", at: "2026-12-17T13:00:00.000Z" },
      { id: "rem_2@2026-12-17T20:00:00.000Z", text: "x".repeat(90), at: "2026-12-17T20:00:00.000Z" },
    ];
    await start({ reminders: async () => items, respond: async () => "" });
    const { client } = await device({ capabilities: ["offline_reminders"] });
    const snapshot = await client.next();
    expect(snapshot).toMatchObject({
      type: "reminders",
      now: expect.any(Number),
      items: [
        { id: "rem_1@2026-12-17T13:00:00.000Z", at: Date.parse("2026-12-17T13:00:00.000Z") / 1000, text: "Tomar agua" },
        { id: "rem_2@2026-12-17T20:00:00.000Z", text: `${"x".repeat(59)}…` },
      ],
    });

    await server.refreshReminders();
    items = items.slice(1);
    await server.refreshReminders();
    expect(await client.next()).toMatchObject({ type: "reminders", items: [{ id: "rem_2@2026-12-17T20:00:00.000Z" }] });
    client.close();
  });

  it("al volver, lo que sonó sin conexión se informa antes de abrir la sesión y se dice qué era", async () => {
    const order: string[] = [];
    const onRemindersFired = vi.fn(async (fired: unknown) => {
      order.push("fired");
      expect(fired).toEqual([{ reminderId: "rem_1", at: "2026-12-17T13:00:00.000Z" }]);
      return "Mientras no tenía conexión sonó un recordatorio: Tomar agua.";
    });
    await start({
      onRemindersFired,
      respond: async () => "",
      speak: async (_text, _session, { onChunk }) => onChunk({ pcm: Buffer.from([1, 2]), sampleRate: 22050 }),
    });
    const { client, first } = await device({
      capabilities: ["offline_reminders"],
      fired: ["rem_1@2026-12-17T13:00:00.000Z", "malo", "@2026-12-17T13:00:00.000Z", "rem 2@ayer", 42],
    });
    order.push(String(first[0]?.type));
    expect(order).toEqual(["fired", "auth_ok"]);
    const announce = (await client.until("announce")).at(-1);
    expect(announce?.text).toBe("Mientras no tenía conexión sonó un recordatorio: Tomar agua.");
    client.close();
  });

  it("si el equipo se desconecta, la orden en curso falla enseguida", async () => {
    let failure: Promise<string> | undefined;
    await start({
      deviceCommandTimeoutMs: 10_000,
      respond: async (_text, _session, { tools }) => {
        failure = tools?.callTool("device_status", {}).catch((e: Error) => e.message);
        return (await failure) ?? "";
      },
    });
    const { client } = await device({ capabilities: ["volume"] });
    pushToTalk(client);
    await client.until("device_command");
    client.close();
    await vi.waitFor(() => expect(failure).toBeDefined());
    await expect(failure).resolves.toBe("El equipo se desconectó.");
  });

  it("un equipo borrado se desconecta en la próxima revisión; los demás siguen", async () => {
    const active = new Set(["dev_a", "dev_b"]);
    let broken = true;
    const config = {
      verifyDeviceToken: async (token: string) => (active.has(token) ? { id: token } : undefined),
      isDeviceActive: async (id: string) => {
        if (broken) throw new Error("disco");
        return active.has(id);
      },
    };
    await start({ ...config, logger: { error: vi.fn() } as never });
    const [a, b, shared] = [await device({ token: "dev_a" }), await device({ token: "dev_b" }), await device()];
    const closed = new Promise<number>((resolve) => a.client.ws.once("close", resolve));
    active.delete("dev_a");

    await server.dropRevoked(); // El registro no se puede leer: no se echa a nadie.
    expect(server.connectionCount()).toBe(3);

    broken = false;
    await server.dropRevoked();
    expect((await a.client.until("auth_error")).at(-1)).toMatchObject({ type: "auth_error" });
    expect(await closed).toBe(4001);
    expect(server.connectionCount()).toBe(2);
    for (const c of [b.client, shared.client]) c.close();
  });
});
