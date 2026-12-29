import { describe, expect, it } from "vitest";

import { Assistant, type ConversationRecord, type ConversationRepository } from "../src/index.js";
import { isSmallTalk } from "../src/small-talk.js";
import { call, scriptedLlm } from "./helpers.js";

describe("isSmallTalk", () => {
  it.each(["hola", "¡Hola!", "Hola, ¿qué tal?", "Buenos días", "hola pilot, cómo estás", "Muchas gracias", "chao"])("saludo: %s", (text) => {
    expect(isSmallTalk(text)).toBe(true);
  });
  it.each(["", "sí", "hola, ¿qué tengo hoy?", "gracias, bórralo", "holanda", "buenas ideas para un post", "hola 2"])("pedido: %s", (text) => {
    expect(isSmallTalk(text)).toBe(false);
  });
});

describe("Assistant con saludos", () => {
  function setup(responses: Parameters<typeof scriptedLlm>[0]) {
    const llm = scriptedLlm(responses);
    const saved = new Map<string, ConversationRecord>();
    const repository = {
      get: async (id: string) => saved.get(id) ?? null,
      newRecord: (channel: "chat", id: string) => ({ id, channel, title: "", createdAt: "", updatedAt: "", messages: [] }),
      save: async (record: ConversationRecord) => void saved.set(record.id, record),
    } as unknown as ConversationRepository;
    const tools = {
      listTools: async () => [{ name: "list_pending", description: "", inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false } }],
      callTool: async () => "[]",
    };
    const assistant = new Assistant({ llm, tools, repository });
    const say = (text: string) => assistant.respond({ channel: "chat", text, conversationId: "c-1", createIfMissing: true });
    return { llm, say };
  }

  it("un saludo va sin herramientas y el pedido siguiente las lleva", async () => {
    const { llm, say } = setup([{ content: "¡Hola!" }, { content: "Nada." }]);
    await say("hola");
    await say("¿qué tengo pendiente?");
    expect(llm.requests.map((r) => r.tools?.length)).toEqual([0, 1]);
  });

  it("si el historial ya usó herramientas, las sigue mandando", async () => {
    const { llm, say } = setup([{ toolCalls: [call("c1")] }, { content: "Nada." }, { content: "De nada." }]);
    await say("¿qué tengo pendiente?");
    await say("gracias");
    expect(llm.requests.at(-1)?.tools).toHaveLength(1);
  });
});
