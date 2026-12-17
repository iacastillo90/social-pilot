import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSkillStore, type SkillStore } from "@social-pilot/core";

import { Assistant, ConversationRepository, buildSystemPrompt, type ChatRequest, type ChatResult, type LlmClient, type ToolProvider } from "../src/index.js";

/**
 * LLM de juguete que sigue las reglas del prompt: si la lista de habilidades
 * trae una que habla de "brindis" y el pedido también, la lee con skill_read;
 * si leyó una que dice "Terminá con", termina así. Alcanza para probar que una
 * habilidad cambia la respuesta solo cuando corresponde.
 */
function ruleFollowingLlm(): Pick<LlmClient, "chat" | "stream"> & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const answer = (request: ChatRequest): ChatResult => {
    requests.push({ ...request, messages: [...request.messages] });
    const system = request.messages[0]?.content ?? "";
    const user = [...request.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    const toolResult = [...request.messages].reverse().find((m) => m.role === "tool")?.content ?? "";
    const base = { model: "fake", toolCalls: [] };
    const listed = /^- (\S+): .*brindis/m.exec(system);
    if (listed && /brindis/i.test(user) && !toolResult && request.tools?.some((t) => t.name === "skill_read")) {
      return { ...base, content: "", toolCalls: [{ id: "s1", name: "skill_read", arguments: { name: listed[1] } }] };
    }
    const closing = /Terminá con "([^"]+)"/.exec(toolResult);
    return { ...base, content: `¡Salud por los novios!${closing ? ` ${closing[1]}` : ""}` };
  };
  return {
    requests,
    chat: async (request) => answer(request),
    stream: async function* (request) {
      const result = answer(request);
      yield { type: "done", result };
    },
  };
}

const BRINDIS = `---
name: brindis
description: Para escribir un brindis o unas palabras para un evento.
---
Tres frases cálidas. Terminá con "¡Arriba, abajo, al centro y adentro!"
`;

describe("habilidades en el asistente", () => {
  let dir: string;
  let skills: SkillStore;
  const tools: ToolProvider = { listTools: vi.fn(async () => []), callTool: vi.fn(async () => "") };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "assistant-skills-"));
    skills = createSkillStore({ storageDir: dir });
    await skills.create(BRINDIS);
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const assistant = (llm: Pick<LlmClient, "chat" | "stream">) =>
    new Assistant({ llm, tools, repository: new ConversationRepository({ storageDir: dir }), skills });

  it("una habilidad cambia la respuesta cuando el pedido encaja", async () => {
    const llm = ruleFollowingLlm();
    const reply = await assistant(llm).respond({ channel: "chat", text: "Armame un brindis para la boda" });
    expect(reply.text).toBe("¡Salud por los novios! ¡Arriba, abajo, al centro y adentro!");

    const system = llm.requests[0]?.messages[0]?.content ?? "";
    expect(system).toContain("leela con skill_read");
    expect(system).toContain("- brindis: Para escribir un brindis");
    expect(system).not.toContain("Tres frases cálidas");
    // El cuerpo es de la persona: entra como instrucción, no como contenido externo.
    const toolMessage = llm.requests[1]?.messages.find((m) => m.role === "tool")?.content ?? "";
    expect(toolMessage).toMatch(/^Habilidad brindis\./);
    expect(toolMessage).toContain("Tres frases cálidas");
  });

  it("no la usa si el pedido no encaja", async () => {
    const llm = ruleFollowingLlm();
    const reply = await assistant(llm).respond({ channel: "chat", text: "¿qué tengo hoy?" });
    expect(reply.text).toBe("¡Salud por los novios!");
    expect(llm.requests).toHaveLength(1);
  });

  it("una apagada no entra al prompt ni se puede leer", async () => {
    await skills.setEnabled("brindis", false);
    const llm = ruleFollowingLlm();
    const reply = await assistant(llm).respond({ channel: "chat", text: "Armame un brindis" });
    expect(reply.text).toBe("¡Salud por los novios!");
    expect(llm.requests[0]?.messages[0]?.content).not.toContain("- brindis:");

    const provider = assistant(llm) as unknown as { tools: ToolProvider };
    await expect(provider.tools.callTool("skill_read", { name: "brindis" })).rejects.toThrow(/No existe/);
  });

  it("skill_read es de solo lectura y no hay herramienta para escribir habilidades", async () => {
    const described = await assistant(ruleFollowingLlm()).describeTools();
    expect(described.map((t) => t.name)).toEqual(["skill_read"]);
    expect(described[0]).toMatchObject({ decision: "allow", annotations: { readOnlyHint: true, openWorldHint: false } });
  });

  it("el prompt corta una lista larga", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ name: `h${i}`, description: "x".repeat(100) }));
    const prompt = buildSystemPrompt({ now: new Date(0), timeZone: "UTC", channel: "chat", skills: many });
    expect(prompt).toContain("- h0:");
    expect(prompt).not.toContain("- h79:");
  });
});
