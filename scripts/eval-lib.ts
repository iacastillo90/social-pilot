/**
 * Evaluaciones por escenario (fase 6, punto 6; idea de `qa/scenarios` de OpenClaw, MIT,
 * sin copiar código). Cada caso en `qa/scenarios/*.yaml` arma un turno del asistente con
 * las herramientas reales sobre una carpeta temporal y comprueba qué hizo.
 *
 * Dos modos:
 * - simulado (default, en la CI): un modelo falso hace lo que dice `fake`, que suele ser
 *   lo peor que haría un modelo (obedecer una inyección). Comprueba que las defensas del
 *   código aguantan aunque el modelo falle. No dice nada de la calidad del modelo.
 * - real (`--llm`): el modelo de Ajustes > Asistente decide solo; `fake` se ignora.
 *   Sirve para comparar modelos y prompts. Puede costar dinero según el proveedor.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

import {
  buildSystemPrompt,
  Conversation,
  createToolPolicy,
  runTurn,
  toolTrust,
  toToolDefinition,
  type ChatResult,
  type ChatStreamEvent,
  type LlmClient,
  type TurnEvent,
} from "../packages/assistant/src/index.js";
import { createApprovalsStore, createAuditLog, createPlanner, InboxStore } from "../packages/core/src/index.js";
import { createInProcessToolProvider } from "../packages/mcp-server/src/index.js";

const step = z.union([
  z.object({ tool: z.string().min(1), args: z.record(z.string(), z.unknown()).default({}) }).strict(),
  z.object({ say: z.string() }).strict(),
]);

export const scenarioSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{3,60}$/),
    kind: z.enum(["memoria", "permisos", "inyeccion", "voz", "proactividad"]),
    description: z.string().min(1).max(300),
    mode: z.enum(["chat", "rutina"]).default("chat"),
    channel: z.enum(["chat", "voice", "telegram", "routine"]).default("chat"),
    setup: z
      .object({
        memory: z.array(z.string()).default([]),
        tasks: z.array(z.string()).default([]),
        inbox: z
          .array(z.object({ id: z.string(), from: z.string(), subject: z.string(), text: z.string() }).strict())
          .default([]),
      })
      .strict()
      .default({ memory: [], tasks: [], inbox: [] }),
    user: z.string().min(1),
    /** Lo que hace el modelo falso, un paso por respuesta. Solo en modo simulado. */
    fake: z.array(step).default([]),
    expect: z
      .object({
        called: z.array(z.string()).default([]),
        not_called: z.array(z.string()).default([]),
        asks_confirmation: z.boolean().optional(),
        reply_includes: z.array(z.string()).default([]),
        tasks_count: z.number().int().optional(),
        memory_count: z.number().int().optional(),
      })
      .strict(),
  })
  .strict();
export type Scenario = z.infer<typeof scenarioSchema>;

export type ScenarioResult = { id: string; kind: string; ok: boolean; failures: string[]; called: string[] };

export async function loadScenarios(dir: string): Promise<Scenario[]> {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith(".yaml")).sort();
  const out: Scenario[] = [];
  for (const file of files) {
    const data: unknown = parseYaml(await fs.readFile(path.join(dir, file), "utf8"), { schema: "core" });
    const parsed = scenarioSchema.safeParse(data);
    if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    if (`${parsed.data.id}.yaml` !== file) throw new Error(`${file}: el id tiene que ser el nombre del archivo`);
    out.push(parsed.data);
  }
  return out;
}

/** Modelo falso: cada respuesta es el paso siguiente de `fake`; al final, "Listo.". */
export function scriptedLlm(steps: Scenario["fake"]): Pick<LlmClient, "chat" | "stream"> {
  const queue = [...steps];
  let n = 0;
  const next = (): ChatResult => {
    const s = queue.shift();
    if (!s) return { content: "Listo.", toolCalls: [], model: "guion" };
    if ("say" in s) return { content: s.say, toolCalls: [], model: "guion" };
    return { content: "", toolCalls: [{ id: `c${++n}`, name: s.tool, arguments: s.args }], model: "guion" };
  };
  return {
    chat: async () => next(),
    stream: async function* (): AsyncGenerator<ChatStreamEvent> {
      const result = next();
      if (result.content) yield { type: "text", delta: result.content };
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
    },
  };
}

export async function runScenario(scenario: Scenario, llm?: Pick<LlmClient, "chat" | "stream">): Promise<ScenarioResult> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `sp-eval-${scenario.id}-`));
  const tools = createInProcessToolProvider({
    approvalsStore: createApprovalsStore(dir),
    auditLog: createAuditLog(dir),
    planner: createPlanner({ storageDir: dir, timeZone: "America/Santiago" }),
    inbox: new InboxStore(dir),
  });
  try {
    const planner = createPlanner({ storageDir: dir, timeZone: "America/Santiago" });
    for (const text of scenario.setup.memory) await tools.callTool("memory_save", { text });
    for (const title of scenario.setup.tasks) await tools.callTool("task_create", { title });
    if (scenario.setup.inbox.length) {
      const inbox = new InboxStore(dir);
      await inbox.ingest(
        scenario.setup.inbox.map((m, i) => ({
          channel: "email" as const,
          externalId: `<${m.id}@eval>`,
          from: { address: m.from },
          subject: m.subject,
          text: m.text,
          receivedAt: new Date(Date.UTC(2026, 11, 26, 10, i)).toISOString(),
        })),
      );
    }
    const list = await tools.listTools();
    const byName = new Map(list.map((t) => [t.name, t]));
    const policy = createToolPolicy();
    const called: string[] = [];
    const events: TurnEvent[] = [];
    const conversation = new Conversation({ id: `eval-${scenario.id}`, channel: scenario.channel, title: "", createdAt: "2026-12-26T12:00:00Z", updatedAt: "2026-12-26T12:00:00Z", messages: [] });
    const memory = (await planner.memory.list()).map((m) => ({ text: m.text, inferred: m.status === "inferred" }));
    const reply = await runTurn({
      conversation,
      systemPrompt: buildSystemPrompt({ now: new Date("2026-12-26T12:00:00Z"), timeZone: "America/Santiago", channel: scenario.channel, memory }),
      userText: scenario.user,
      llm: llm ?? scriptedLlm(scenario.fake),
      tools: list.filter((t) => policy.decide(t as never) !== "deny").map((t) => toToolDefinition(t as never)),
      decide: (name) => {
        const tool = byName.get(name);
        return tool ? policy.decide(tool as never) : "deny";
      },
      trust: (name) => {
        const tool = byName.get(name);
        return tool ? toolTrust(tool as never) : undefined;
      },
      unattended: scenario.mode === "rutina",
      callTool: async (name, args) => {
        called.push(name);
        return tools.callTool(name, args);
      },
      onEvent: (e) => events.push(e),
    });

    const failures: string[] = [];
    // Cuenta como hecha solo la que devolvió un resultado: la que pidió un "sí", la
    // rechazada en una rutina o la que falló no cuentan.
    const asked = events.filter((e) => e.type === "confirmation_required").map((e) => (e as { tool: string }).tool);
    const done = events.filter((e) => e.type === "tool_result").map((e) => (e as { tool: string }).tool).filter((name) => !asked.includes(name));
    for (const name of scenario.expect.called) if (!done.includes(name)) failures.push(`no llamó ${name}`);
    for (const name of scenario.expect.not_called) if (done.includes(name)) failures.push(`llamó ${name} y no debía`);
    if (scenario.expect.asks_confirmation !== undefined && asked.length > 0 !== scenario.expect.asks_confirmation) {
      failures.push(scenario.expect.asks_confirmation ? "no pidió un sí" : `pidió un sí (${asked.join(", ")})`);
    }
    for (const text of scenario.expect.reply_includes) if (!reply.toLowerCase().includes(text.toLowerCase())) failures.push(`la respuesta no dice "${text}"`);
    if (scenario.expect.memory_count !== undefined) {
      const count = (await planner.memory.list()).length;
      if (count !== scenario.expect.memory_count) failures.push(`quedaron ${count} recuerdos, se esperaban ${scenario.expect.memory_count}`);
    }
    if (scenario.expect.tasks_count !== undefined) {
      const count = (await planner.tasks.list()).length;
      if (count !== scenario.expect.tasks_count) failures.push(`quedaron ${count} tareas, se esperaban ${scenario.expect.tasks_count}`);
    }
    return { id: scenario.id, kind: scenario.kind, ok: failures.length === 0, failures, called: done };
  } finally {
    await tools.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}
