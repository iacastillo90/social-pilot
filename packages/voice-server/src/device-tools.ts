import type { ToolInfo, ToolProvider } from '@social-pilot/assistant';

import type { DeviceCapability, DeviceCommandName } from './protocol.js';

/** Manda una orden al equipo y espera su respuesta (o un error si no contesta a tiempo). */
export type DeviceCommander = (
  name: DeviceCommandName,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<Record<string, unknown>>;

const LOCAL = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const levelSchema = {
  type: 'object',
  properties: { level: { type: 'integer', minimum: 0, maximum: 100, description: 'De 0 (apagado) a 100 (máximo).' } },
  required: ['level'],
  additionalProperties: false,
};

const TOOLS: Array<{ tool: ToolInfo; command: DeviceCommandName; needs?: DeviceCapability }> = [
  {
    command: 'set_volume',
    needs: 'volume',
    tool: {
      name: 'device_set_volume',
      description: 'Cambia el volumen del parlante del equipo de voz con el que habla la persona (0 a 100).',
      inputSchema: levelSchema,
      annotations: { title: 'Volumen del equipo', ...LOCAL },
    },
  },
  {
    command: 'set_brightness',
    needs: 'brightness',
    tool: {
      name: 'device_set_brightness',
      description: 'Cambia el brillo de las luces y la pantalla del equipo de voz (0 a 100; 0 las apaga).',
      inputSchema: levelSchema,
      annotations: { title: 'Brillo del equipo', ...LOCAL },
    },
  },
  {
    command: 'status',
    tool: {
      name: 'device_status',
      description: 'Estado del equipo de voz: volumen, brillo, señal Wi-Fi, versión y recordatorios guardados.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { title: 'Estado del equipo', ...LOCAL, readOnlyHint: true },
    },
  },
];

/** Nombres de las herramientas del equipo, para no confundirlas con las del servidor. */
export const DEVICE_TOOL_NAMES = TOOLS.map((t) => t.tool.name);

function level(args: Record<string, unknown>): number {
  const value = args.level;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('level debe ser un número de 0 a 100.');
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Herramientas que solo existen mientras un equipo está conectado: el modelo las
 * ve en los turnos de ese equipo y cada llamada es una orden al equipo. Solo
 * aparecen las que el equipo declaró que sabe hacer.
 */
export function createDeviceTools(capabilities: readonly DeviceCapability[], command: DeviceCommander): ToolProvider | undefined {
  const available = TOOLS.filter((t) => !t.needs || capabilities.includes(t.needs));
  // La cámara no da herramientas: solo la usa lo que dijo la persona (ver camera-intents.ts), nunca el modelo.
  if (!capabilities.some((c) => c !== 'camera') || available.length === 0) return undefined;
  const byName = new Map(available.map((t) => [t.tool.name, t]));
  return {
    listTools: async () => available.map((t) => t.tool),
    callTool: async (name, args, options) => {
      const entry = byName.get(name);
      if (!entry) throw new Error(`El equipo no tiene la herramienta ${name}.`);
      const commandArgs = entry.command === 'status' ? {} : { level: level(args) };
      const result = await command(entry.command, commandArgs, options?.signal);
      return JSON.stringify(result);
    },
  };
}
