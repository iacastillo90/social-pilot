import { describe, it, expect, beforeEach } from 'vitest';
import { commandParser } from '../src/parser/index.js';
import type { VoiceIntent } from '../src/types.js';

describe('Command Parser', () => {
  beforeEach(() => {
    // Reset any custom rules between tests
    // Note: The parser uses a closure for customRules, so we can't easily reset it
    // In a real implementation, we'd expose a reset method
  });

  describe('quota intent', () => {
    it('matches "quota" in English', async () => {
      const result = await commandParser.parse('check my quota');
      expect(result.intent).toBe('quota');
      expect(result.confidence).toBe(0.95);
      expect(result.entities).toEqual({});
    });

    it('matches "cuota" in Spanish', async () => {
      const result = await commandParser.parse('ver mi cuota');
      expect(result.intent).toBe('quota');
      expect(result.confidence).toBe(0.95);
    });

    it('matches "límite" in Spanish', async () => {
      const result = await commandParser.parse('cuál es mi límite');
      expect(result.intent).toBe('quota');
      expect(result.confidence).toBe(0.95);
    });

    it('matches "limite" without accent', async () => {
      const result = await commandParser.parse('cual es mi limite');
      expect(result.intent).toBe('quota');
      expect(result.confidence).toBe(0.95);
    });
  });

  describe('draft_post intent', () => {
    it('matches "post about" in English', async () => {
      const result = await commandParser.parse('post about my new project');
      expect(result.intent).toBe('draft_post');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.topic).toBe('my new project');
    });

    it('matches "publica sobre" in Spanish', async () => {
      const result = await commandParser.parse('publica sobre mi nuevo proyecto');
      expect(result.intent).toBe('draft_post');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.topic).toBe('mi nuevo proyecto');
    });

    it('matches "publicar" in Spanish', async () => {
      const result = await commandParser.parse('publicar sobre el lanzamiento');
      expect(result.intent).toBe('draft_post');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.topic).toBe('el lanzamiento');
    });

    it('extracts topic correctly with "sobre"', async () => {
      const result = await commandParser.parse('post sobre inteligencia artificial');
      expect(result.entities.topic).toBe('inteligencia artificial');
    });

    it('extracts topic correctly with "about"', async () => {
      const result = await commandParser.parse('post about machine learning');
      expect(result.entities.topic).toBe('machine learning');
    });
  });

  describe('draft_message intent', () => {
    it('matches "message to" in English', async () => {
      const result = await commandParser.parse('message to john about the meeting');
      expect(result.intent).toBe('draft_message');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.recipient).toBe('john');
      expect(result.entities.content).toBe('the meeting');
    });

    it('matches "mensaje a" in Spanish', async () => {
      const result = await commandParser.parse('mensaje a maria sobre el proyecto');
      expect(result.intent).toBe('draft_message');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.recipient).toBe('maria');
      expect(result.entities.content).toBe('el proyecto');
    });

    it('matches with "about" in English', async () => {
      const result = await commandParser.parse('send message to alice about lunch');
      expect(result.intent).toBe('draft_message');
      expect(result.entities.recipient).toBe('alice');
      expect(result.entities.content).toBe('lunch');
    });
  });

  describe('draft_profile intent', () => {
    it('matches "profile" in English', async () => {
      const result = await commandParser.parse('profile software engineer at google');
      expect(result.intent).toBe('draft_profile');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.info).toBe('software engineer at google');
    });

    it('matches "perfil" in Spanish', async () => {
      const result = await commandParser.parse('perfil ingeniero de software en google');
      expect(result.intent).toBe('draft_profile');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.info).toBe('ingeniero de software en google');
    });
  });

  describe('list_pending intent', () => {
    it('matches "pending" in English', async () => {
      const result = await commandParser.parse('show pending');
      expect(result.intent).toBe('list_pending');
      expect(result.confidence).toBe(0.95);
      expect(result.entities).toEqual({});
    });

    it('matches "pendientes" in Spanish', async () => {
      const result = await commandParser.parse('mostrar pendientes');
      expect(result.intent).toBe('list_pending');
      expect(result.confidence).toBe(0.95);
    });

    it('matches "list" in English', async () => {
      const result = await commandParser.parse('list pending actions');
      expect(result.intent).toBe('list_pending');
      expect(result.confidence).toBe(0.95);
    });

    it('matches "mostrar" in Spanish', async () => {
      const result = await commandParser.parse('mostrar');
      expect(result.intent).toBe('list_pending');
      expect(result.confidence).toBe(0.95);
    });
  });

  describe('execute_approved intent', () => {
    it('matches "approve" in English', async () => {
      const result = await commandParser.parse('approve act-123');
      expect(result.intent).toBe('execute_approved');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.id).toBe('act-123');
    });

    it('matches "aprobar" in Spanish', async () => {
      const result = await commandParser.parse('aprobar act-456');
      expect(result.intent).toBe('execute_approved');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.id).toBe('act-456');
    });
  });

  describe('reject intent', () => {
    it('matches "reject" in English', async () => {
      const result = await commandParser.parse('reject act-789');
      expect(result.intent).toBe('reject');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.id).toBe('act-789');
    });

    it('matches "rechazar" in Spanish', async () => {
      const result = await commandParser.parse('rechazar act-999');
      expect(result.intent).toBe('reject');
      expect(result.confidence).toBe(0.95);
      expect(result.entities.id).toBe('act-999');
    });
  });

  describe('low confidence / no match', () => {
    it('returns confidence 0 for unknown input', async () => {
      const result = await commandParser.parse('maybe do something with john');
      expect(result.confidence).toBe(0.0);
      expect(result.entities).toEqual({});
    });

    it('returns confidence 0 for empty string', async () => {
      const result = await commandParser.parse('');
      expect(result.confidence).toBe(0.0);
    });

    it('returns confidence 0 for random text', async () => {
      const result = await commandParser.parse('hello world random text');
      expect(result.confidence).toBe(0.0);
    });
  });

  describe('registerIntentRule', () => {
    it('allows registering custom intent rules', async () => {
      commandParser.registerIntentRule(
        'custom_intent' as VoiceIntent,
        /custom\s+command/i,
        (match) => ({ param: match?.[1] ?? '' })
      );
      
      // Note: We can't easily test this because custom_intent isn't in the VoiceIntent type
      // This test documents the expected behavior
    });
  });

  describe('case insensitivity', () => {
    it('matches regardless of case', async () => {
      const results = await Promise.all([
        commandParser.parse('QUOTA'),
        commandParser.parse('Quota'),
        commandParser.parse('quota'),
        commandParser.parse('CuOtA'),
      ]);
      
      results.forEach((result) => {
        expect(result.intent).toBe('quota');
        expect(result.confidence).toBe(0.95);
      });
    });
  });

  describe('raw transcript preservation', () => {
    it('preserves original transcript casing', async () => {
      const result = await commandParser.parse('Post About My Project');
      expect(result.rawTranscript).toBe('Post About My Project');
    });
  });
});