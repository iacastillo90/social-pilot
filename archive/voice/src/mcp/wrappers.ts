import type { VoiceCommand, VoiceIntent } from '../types.js';

// Type for the MCP client - using a generic interface to avoid circular deps
interface MCPClient {
  callTool(name: string, args: Record<string, unknown>): Promise<{ content: Array<{ type: string; text: string }> }>;
}

let mcpClientInstance: MCPClient | null = null;

export function setMCPClient(client: MCPClient): void {
  mcpClientInstance = client;
}

export function getMCPClient(): MCPClient | null {
  return mcpClientInstance;
}

async function callMCPTool(toolName: string, args: Record<string, unknown>): Promise<string> {
  const client = getMCPClient();
  
  if (!client) {
    // Return mock responses for testing/development without MCP server
    return getMockResponse(toolName, args);
  }
  
  try {
    const result = await client.callTool(toolName, args);
    const textContent = result.content
      .filter((c) => c.type === 'text')
      .map((c) => c.text)
      .join('\n');
    return textContent || 'Operation completed';
  } catch (error) {
    throw new Error(`MCP tool ${toolName} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function getMockResponse(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case 'quota': {
      const used = (args.used as Record<string, number>) ?? { publish_post: 0, message_reply: 0, profile_update: 0 };
      const limits = (args.limits as Record<string, number>) ?? { publish_post: 5, message_reply: 20, profile_update: 5 };
      const remaining = {
        publish_post: (limits.publish_post ?? 5) - (used.publish_post ?? 0),
        message_reply: (limits.message_reply ?? 20) - (used.message_reply ?? 0),
        profile_update: (limits.profile_update ?? 5) - (used.profile_update ?? 0),
      };
      return `Cuota disponible: ${remaining.publish_post} de ${limits.publish_post ?? 5} posts, ${remaining.message_reply} de ${limits.message_reply ?? 20} mensajes, ${remaining.profile_update} de ${limits.profile_update ?? 5} actualizaciones de perfil`;
    }
    case 'draft_post':
      return `Borrador de post creado con éxito sobre: ${args.topic || 'tema no especificado'}`;
    case 'draft_message':
      return `Borrador de mensaje creado para ${args.recipient || 'destinatario desconocido'}: ${args.content || 'sin contenido'}`;
    case 'draft_profile':
      return `Borrador de perfil actualizado con: ${args.info || 'información no especificada'}`;
    case 'list_pending':
      return 'No hay acciones pendientes';
    case 'execute_approved':
      return `Acción ${args.id || 'desconocida'} aprobada y ejecutada`;
    case 'reject':
      return `Acción ${args.id || 'desconocida'} rechazada`;
    default:
      return `Herramienta ${toolName} ejecutada`;
  }
}

export async function executeVoiceCommand(cmd: VoiceCommand): Promise<string> {
  const { intent, entities } = cmd;
  
  try {
    switch (intent) {
      case 'quota':
        return await callMCPTool('quota', {});
      
      case 'draft_post':
        return await callMCPTool('draft_post', { topic: entities.topic || '' });
      
      case 'draft_message':
        return await callMCPTool('draft_message', {
          recipient: entities.recipient || '',
          content: entities.content || '',
        });
      
      case 'draft_profile':
        return await callMCPTool('draft_profile', { info: entities.info || '' });
      
      case 'list_pending':
        return await callMCPTool('list_pending', {});
      
      case 'execute_approved':
        return await callMCPTool('execute_approved', { id: entities.id || '' });
      
      case 'reject':
        return await callMCPTool('reject', { id: entities.id || '' });
      
      default:
        throw new Error(`Intent desconocido: ${intent}`);
    }
  } catch (error) {
    return `Error al ejecutar comando: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function getIntentToToolMap(): Record<VoiceIntent, string> {
  return {
    quota: 'quota',
    draft_post: 'draft_post',
    draft_message: 'draft_message',
    draft_profile: 'draft_profile',
    list_pending: 'list_pending',
    execute_approved: 'execute_approved',
    reject: 'reject',
  };
}