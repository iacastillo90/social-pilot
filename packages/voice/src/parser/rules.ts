import type { VoiceIntent, ParserRule } from '../types.js';

export const INTENT_RULES: ParserRule[] = [
  {
    intent: 'quota',
    pattern: /quota|cuota|limite|límite/i,
    extract: () => ({}),
  },
  {
    intent: 'draft_post',
    pattern: /(?:post|publica|publicar)\s+(?:sobre|about)?\s*(.+)/i,
    extract: (match) => ({ topic: match?.[1]?.trim() ?? '' }),
  },
  {
    intent: 'draft_message',
    pattern: /(?:mensaje|message)\s+(?:a|to)\s+(\w+)\s+(?:sobre|about)?\s*(.+)/i,
    extract: (match) => ({
      recipient: match?.[1]?.trim() ?? '',
      content: match?.[2]?.trim() ?? '',
    }),
  },
  {
    intent: 'draft_profile',
    pattern: /(?:perfil|profile)\s+(.+)/i,
    extract: (match) => ({ info: match?.[1]?.trim() ?? '' }),
  },
  {
    intent: 'list_pending',
    pattern: /(?:pendientes|pending|mostrar|list)/i,
    extract: () => ({}),
  },
  {
    intent: 'execute_approved',
    pattern: /(?:aprobar|approve)\s+([\w-]+)/i,
    extract: (match) => ({ id: match?.[1]?.trim() ?? '' }),
  },
  {
    intent: 'reject',
    pattern: /(?:rechazar|reject)\s+([\w-]+)/i,
    extract: (match) => ({ id: match?.[1]?.trim() ?? '' }),
  },
];

export function getRules(): ParserRule[] {
  return [...INTENT_RULES];
}

export function getRuleForIntent(intent: VoiceIntent): ParserRule | undefined {
  return INTENT_RULES.find((rule) => rule.intent === intent);
}