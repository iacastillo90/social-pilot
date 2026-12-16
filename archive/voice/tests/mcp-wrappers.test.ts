import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeVoiceCommand, setMCPClient, getMCPClient, getIntentToToolMap } from '../src/mcp/wrappers.js';
import type { VoiceCommand } from '../src/types.js';

describe('MCP Voice Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMCPClient(null);
  });

  afterEach(() => {
    setMCPClient(null);
  });

  describe('executeVoiceCommand with mock responses (no MCP client)', () => {
    it('handles quota intent', async () => {
      const cmd: VoiceCommand = {
        intent: 'quota',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'check my quota',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Cuota disponible');
      expect(response).toContain('posts');
      expect(response).toContain('mensajes');
      expect(response).toContain('actualizaciones');
    });

    it('handles draft_post intent with topic', async () => {
      const cmd: VoiceCommand = {
        intent: 'draft_post',
        confidence: 0.95,
        entities: { topic: 'my new project' },
        rawTranscript: 'post about my new project',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Borrador de post creado con éxito');
      expect(response).toContain('my new project');
    });

    it('handles draft_message intent with recipient and content', async () => {
      const cmd: VoiceCommand = {
        intent: 'draft_message',
        confidence: 0.95,
        entities: { recipient: 'john', content: 'meeting tomorrow' },
        rawTranscript: 'message to john about meeting tomorrow',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Borrador de mensaje creado para john');
      expect(response).toContain('meeting tomorrow');
    });

    it('handles draft_profile intent', async () => {
      const cmd: VoiceCommand = {
        intent: 'draft_profile',
        confidence: 0.95,
        entities: { info: 'software engineer' },
        rawTranscript: 'profile software engineer',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Borrador de perfil actualizado con');
      expect(response).toContain('software engineer');
    });

    it('handles list_pending intent', async () => {
      const cmd: VoiceCommand = {
        intent: 'list_pending',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'show pending',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('No hay acciones pendientes');
    });

    it('handles execute_approved intent with id', async () => {
      const cmd: VoiceCommand = {
        intent: 'execute_approved',
        confidence: 0.95,
        entities: { id: 'act-123' },
        rawTranscript: 'approve act-123',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Acción act-123 aprobada y ejecutada');
    });

    it('handles reject intent with id', async () => {
      const cmd: VoiceCommand = {
        intent: 'reject',
        confidence: 0.95,
        entities: { id: 'act-456' },
        rawTranscript: 'reject act-456',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Acción act-456 rechazada');
    });
  });

  describe('executeVoiceCommand with MCP client', () => {
    it('calls MCP client for quota', async () => {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Quota status: 3/5 posts remaining' }],
        }),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'quota',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'check quota',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(mockClient.callTool).toHaveBeenCalledWith('quota', {});
      expect(response).toBe('Quota status: 3/5 posts remaining');
    });

    it('calls MCP client for draft_post with topic', async () => {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Draft created: Post about AI' }],
        }),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'draft_post',
        confidence: 0.95,
        entities: { topic: 'AI' },
        rawTranscript: 'post about AI',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(mockClient.callTool).toHaveBeenCalledWith('draft_post', { topic: 'AI' });
      expect(response).toBe('Draft created: Post about AI');
    });

    it('calls MCP client for draft_message with recipient and content', async () => {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Message drafted for Alice' }],
        }),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'draft_message',
        confidence: 0.95,
        entities: { recipient: 'alice', content: 'hello' },
        rawTranscript: 'message to alice about hello',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(mockClient.callTool).toHaveBeenCalledWith('draft_message', {
        recipient: 'alice',
        content: 'hello',
      });
      expect(response).toBe('Message drafted for Alice');
    });

    it('calls MCP client for execute_approved with id', async () => {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Action approved' }],
        }),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'execute_approved',
        confidence: 0.95,
        entities: { id: 'act-789' },
        rawTranscript: 'approve act-789',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(mockClient.callTool).toHaveBeenCalledWith('execute_approved', { id: 'act-789' });
      expect(response).toBe('Action approved');
    });

    it('handles MCP client errors gracefully', async () => {
      const mockClient = {
        callTool: vi.fn().mockRejectedValue(new Error('MCP server unavailable')),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'quota',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'check quota',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Error al ejecutar comando');
      expect(response).toContain('MCP server unavailable');
    });

    it('handles non-text MCP responses', async () => {
      const mockClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'image', data: 'base64...' }],
        }),
      };
      
      setMCPClient(mockClient);
      
      const cmd: VoiceCommand = {
        intent: 'quota',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'check quota',
      };
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toBe('Operation completed');
    });
  });

  describe('getIntentToToolMap', () => {
    it('returns correct mapping for all intents', () => {
      const map = getIntentToToolMap();
      
      expect(map.quota).toBe('quota');
      expect(map.draft_post).toBe('draft_post');
      expect(map.draft_message).toBe('draft_message');
      expect(map.draft_profile).toBe('draft_profile');
      expect(map.list_pending).toBe('list_pending');
      expect(map.execute_approved).toBe('execute_approved');
      expect(map.reject).toBe('reject');
    });
  });

  describe('unknown intent handling', () => {
    it('returns error for unknown intent', async () => {
      // Create a command with an intent not in the map
      // We need to bypass TypeScript for this test
      const cmd = {
        intent: 'unknown_intent',
        confidence: 0.95,
        entities: {},
        rawTranscript: 'do something unknown',
      } as VoiceCommand;
      
      const response = await executeVoiceCommand(cmd);
      
      expect(response).toContain('Error al ejecutar comando');
      expect(response).toContain('Intent desconocido');
    });
  });

  describe('MCP client management', () => {
    it('sets and gets MCP client', () => {
      const mockClient = { callTool: vi.fn() };
      
      setMCPClient(mockClient);
      expect(getMCPClient()).toBe(mockClient);
      
      setMCPClient(null);
      expect(getMCPClient()).toBeNull();
    });
  });
});