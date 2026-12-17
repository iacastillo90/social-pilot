import type { ToolInfo, ToolProvider } from "./tools.js";

/** Lo que el asistente necesita de las habilidades (en producción, el SkillStore de core). */
export type SkillSource = {
  enabled(): Promise<{ name: string; description: string }[]>;
  read(name: string): Promise<{ name: string; body: string }>;
};

export const SKILL_READ_TOOL: ToolInfo = {
  name: "skill_read",
  description:
    "Lee las instrucciones completas de una habilidad de la lista del prompt. Leela antes de responder cuando el pedido encaja con su descripción y seguí sus pasos.",
  inputSchema: {
    type: "object",
    properties: { name: { type: "string", description: "Nombre exacto de la habilidad.", maxLength: 40 } },
    required: ["name"],
    additionalProperties: false,
  },
  annotations: { title: "Leer habilidad", readOnlyHint: true, openWorldHint: false },
};

/**
 * Suma `skill_read` a las herramientas del asistente. A propósito no hay una
 * herramienta para crear o cambiar habilidades: se escriben solo desde el
 * panel, así un texto de afuera no puede dejar una instrucción guardada.
 */
export function withSkillTools(base: ToolProvider, skills: SkillSource): ToolProvider {
  return {
    async listTools(options) {
      const own = await base.listTools(options);
      return own.some((t) => t.name === SKILL_READ_TOOL.name) ? own : [...own, SKILL_READ_TOOL];
    },
    async callTool(name, args, options) {
      if (name !== SKILL_READ_TOOL.name) return base.callTool(name, args, options);
      const skillName = typeof args.name === "string" ? args.name.trim().slice(0, 40) : "";
      const skill = await skills.read(skillName);
      return `Habilidad ${skill.name}. Seguí estas instrucciones para este pedido, sin saltear las reglas de siempre (confirmaciones y cola de aprobación):\n\n${skill.body}`;
    },
  };
}
