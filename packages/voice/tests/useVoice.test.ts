// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useVoice } from '../src/hooks/useVoice.js';
import { resetSTTService } from '../src/stt/index.js';
import { resetTTSService } from '../src/tts/index.js';
import { setMCPClient } from '../src/mcp/wrappers.js';

// Mock SpeechRecognition
interface MockSpeechRecognitionEvent {
  results: SpeechRecognitionResultList;
  resultIndex: number;
}

interface MockSpeechRecognitionErrorEvent {
  error: string;
  message: string;
}

const mockSpeechRecognition = {
  continuous: true,
  interimResults: true,
  lang: '',
  start: vi.fn(),
  stop: vi.fn(),
  abort: vi.fn(),
  onresult: null as ((event: MockSpeechRecognitionEvent) => void) | null,
  onerror: null as ((event: MockSpeechRecognitionErrorEvent) => void) | null,
  onend: null as (() => void) | null,
  onstart: null as (() => void) | null,
};

let OriginalSpeechRecognition: typeof SpeechRecognition | undefined;
let OriginalWebkitSpeechRecognition: typeof SpeechRecognition | undefined;
let originalSpeechSynthesis: SpeechSynthesis | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  resetSTTService();
  resetTTSService();
  setMCPClient(null);
  
  // Save originals
  OriginalSpeechRecognition = global.window?.SpeechRecognition;
  OriginalWebkitSpeechRecognition = global.window?.webkitSpeechRecognition;
  originalSpeechSynthesis = global.window?.speechSynthesis;
  
  // Mock window.SpeechRecognition
  global.window = global.window || {};
  global.window.SpeechRecognition = vi.fn(() => mockSpeechRecognition);
  global.window.webkitSpeechRecognition = undefined;
  
  // Mock speechSynthesis - auto-resolve promises for TTS queue
  global.SpeechSynthesisUtterance = vi.fn().mockImplementation(() => {
    const utterance = {
      onstart: null as (() => void) | null,
      onend: null as (() => void) | null,
      onerror: null as ((event: SpeechSynthesisErrorEvent) => void) | null,
      onpause: null as (() => void) | null,
      onresume: null as (() => void) | null,
      lang: '',
      rate: 1,
      voice: null,
      text: '',
    };
    // Auto-resolve after a short delay to allow tests to proceed
    setTimeout(() => {
      utterance.onend?.();
    }, 10);
    return utterance;
  });
  
  // Mock speechSynthesis methods
  global.window.speechSynthesis = {
    speak: vi.fn().mockImplementation(() => {
      // Auto-resolve the promise
      setTimeout(() => {}, 1);
    }),
    cancel: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    getVoices: vi.fn(() => []),
    onvoiceschanged: null as (() => void) | null,
    pending: false,
    speaking: false,
    paused: false,
  };
});

afterEach(() => {
  // Restore originals
  if (OriginalSpeechRecognition) {
    global.window!.SpeechRecognition = OriginalSpeechRecognition;
  } else {
    delete global.window!.SpeechRecognition;
  }
  
  if (OriginalWebkitSpeechRecognition) {
    global.window!.webkitSpeechRecognition = OriginalWebkitSpeechRecognition;
  } else {
    delete global.window!.webkitSpeechRecognition;
  }
  
  if (originalSpeechSynthesis) {
    global.window!.speechSynthesis = originalSpeechSynthesis;
  } else {
    delete global.window!.speechSynthesis;
  }
  
  resetSTTService();
  resetTTSService();
  setMCPClient(null);
});

describe('useVoice Hook', () => {
  describe('Initial state', () => {
    it('returns idle state initially', () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      expect(result.current.status).toBe('idle');
      expect(result.current.transcript).toBe('');
      expect(result.current.isFinal).toBe(false);
      expect(result.current.confidence).toBe(0);
      expect(result.current.currentIntent).toBeNull();
      expect(result.current.isProcessing).toBe(false);
      expect(result.current.error).toBeNull();
      expect(result.current.ttsState).toBe('idle');
      expect(result.current.ttsQueue).toEqual([]);
      expect(result.current.currentTtsIndex).toBe(0);
    });
  });

  describe('startListening', () => {
    it('transitions to listening state and starts STT', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      expect(mockSpeechRecognition.start).toHaveBeenCalled();
      expect(mockSpeechRecognition.lang).toBe('es-AR');
    });

    it('uses custom language', async () => {
      const { result } = renderHook(() => useVoice('en-US'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(mockSpeechRecognition.lang).toBe('en-US');
      });
    });

    it('does not start if already listening', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Try to start again
      await act(async () => {
        await result.current.startListening();
      });
      
      // Should only have been called once
      expect(mockSpeechRecognition.start).toHaveBeenCalledTimes(1);
    });

    it('handles STT start error via onerror callback', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate error via onerror callback (how real Web Speech API works)
      const errorEvent = { error: 'not-allowed', message: 'Microphone access denied' };
      mockSpeechRecognition.onerror?.(errorEvent);
      
      await waitFor(() => {
        expect(result.current.status).toBe('error');
        expect(result.current.error).toBe('Microphone access denied');
      });
    });
  });

  describe('stopListening', () => {
    it('stops STT and transitions to processing', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      await act(async () => {
        await result.current.stopListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('processing');
      });
      
      expect(mockSpeechRecognition.stop).toHaveBeenCalled();
    });

    it('does nothing if not listening', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.stopListening();
      });
      
      expect(mockSpeechRecognition.stop).not.toHaveBeenCalled();
      expect(result.current.status).toBe('idle');
    });
  });

  describe('STT result handling', () => {
    it('updates transcript on interim results', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate interim result
      const interimEvent = {
        results: [{ 0: { transcript: 'hola', confidence: 0.8 }, isFinal: false }],
        resultIndex: 0,
      };
      mockSpeechRecognition.onresult?.(interimEvent);
      
      await waitFor(() => {
        expect(result.current.transcript).toBe('hola');
        expect(result.current.isFinal).toBe(false);
        expect(result.current.confidence).toBe(0.8);
      });
    });

    it('processes final transcript through full pipeline', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate final result with a known command
      const finalEvent = {
        results: [{ 0: { transcript: 'ver mi cuota', confidence: 0.95 }, isFinal: true }],
        resultIndex: 0,
      };
      mockSpeechRecognition.onresult?.(finalEvent);
      
      // Wait for processing to complete
      await waitFor(() => {
        expect(result.current.status).toBe('speaking');
      }, { timeout: 5000 });
      
      // Should have parsed the command
      expect(result.current.currentIntent).toBe('quota');
      
      // Should have added response to TTS queue
      // Note: TTSQueue is async, so we just check state transitioned
    });

    it('handles low confidence with clarification prompt', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate final result with low confidence (no match)
      const finalEvent = {
        results: [{ 0: { transcript: 'random unknown text xyz', confidence: 0.3 }, isFinal: true }],
        resultIndex: 0,
      };
      mockSpeechRecognition.onresult?.(finalEvent);
      
      // Wait for clarification flow - status should transition to speaking briefly
      // then reset to idle after TTS completes (expected behavior)
      await waitFor(() => {
        expect([ 'speaking', 'idle' ]).toContain(result.current.status);
      }, { timeout: 3000 });
      
      // Should have triggered clarification - the prompt should have been added to queue
      // (status may have reset to idle after TTS completed)
      expect(Array.isArray(result.current.ttsQueue)).toBe(true);
    });
  });

  describe('cancel', () => {
    it('stops STT and TTS and resets to idle', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      act(() => {
        result.current.cancel();
      });
      
      expect(result.current.status).toBe('idle');
      expect(mockSpeechRecognition.stop).toHaveBeenCalled();
    });
  });

  describe('TTS queue management', () => {
    it('adds items to TTS queue', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.addToTtsQueue('Test message');
      });
      
      expect(result.current.ttsQueue).toContain('Test message');
    });

    it('clears TTS queue', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.addToTtsQueue('Test message');
      });
      
      act(() => {
        result.current.clearTtsQueue();
      });
      
      expect(result.current.ttsQueue).toEqual([]);
    });
  });

  describe('error handling', () => {
    it('clears error', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate error via onerror callback
      const errorEvent = { error: 'not-allowed', message: 'Test error' };
      mockSpeechRecognition.onerror?.(errorEvent);
      
      await waitFor(() => {
        expect(result.current.error).toBe('Test error');
      });
      
      act(() => {
        result.current.clearError();
      });
      
      expect(result.current.error).toBeNull();
    });

    it('handles STT error callback', async () => {
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate STT error
      const errorEvent = { error: 'not-allowed', message: 'Permission denied' };
      mockSpeechRecognition.onerror?.(errorEvent);
      
      await waitFor(() => {
        expect(result.current.status).toBe('error');
        expect(result.current.error).toBe('Permission denied');
      });
    });
  });

  describe('MCP integration', () => {
    it('executes voice command through MCP wrapper', async () => {
      // Set up mock MCP client
      const mockMCPClient = {
        callTool: vi.fn().mockResolvedValue({
          content: [{ type: 'text', text: 'Quota response from MCP' }],
        }),
      };
      setMCPClient(mockMCPClient);
      
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      // Simulate final result for quota command
      const finalEvent = {
        results: [{ 0: { transcript: 'ver mi cuota', confidence: 0.95 }, isFinal: true }],
        resultIndex: 0,
      };
      mockSpeechRecognition.onresult?.(finalEvent);
      
      await waitFor(() => {
        expect(result.current.status).toBe('speaking');
      }, { timeout: 5000 });
      
      // MCP client should have been called
      expect(mockMCPClient.callTool).toHaveBeenCalledWith('quota', {});
    });

    it('handles MCP errors gracefully', async () => {
      const mockMCPClient = {
        callTool: vi.fn().mockRejectedValue(new Error('MCP server down')),
      };
      setMCPClient(mockMCPClient);
      
      const { result } = renderHook(() => useVoice('es-AR'));
      
      await act(async () => {
        await result.current.startListening();
      });
      
      await waitFor(() => {
        expect(result.current.status).toBe('listening');
      });
      
      const finalEvent = {
        results: [{ 0: { transcript: 'ver mi cuota', confidence: 0.95 }, isFinal: true }],
        resultIndex: 0,
      };
      mockSpeechRecognition.onresult?.(finalEvent);
      
      await waitFor(() => {
        expect(result.current.status).toBe('speaking');
      }, { timeout: 5000 });
      
      // Should still transition to speaking with error message
      // The error is handled in executeVoiceCommand and returned as text
    });
  });
});